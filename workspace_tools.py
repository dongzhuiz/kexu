"""Local workspace backups, sample course and service diagnostics."""
import hashlib
import json
import sqlite3
from datetime import date, datetime
from uuid import uuid4

from fastapi import HTTPException, Request, Response, UploadFile

from agent import AnalysisError, MODEL, client
from materials import extract
from plan import Plan

VERSION = "1.0.0"
TABLES = ("course", "assignment", "task", "analysis", "selfcheck", "revision")
SAMPLE = "kexu-sample-v1"
LIMIT = 128 * 1024**2


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def snapshot(db):
    for table in ("analysis", "selfcheck"):
        if db.execute(f"SELECT 1 FROM {table} WHERE status='running'").fetchone():
            raise HTTPException(409, "请等待智能拆解和自查完成后再备份或恢复")
    data = {t: [dict(r) for r in db.execute(f"SELECT * FROM {t}")] for t in TABLES}
    blob = encode(dict(format="kexu-1", created=datetime.now().isoformat(timespec="seconds"),
                       data=data, checksum=hashlib.sha256(encode(data)).hexdigest()))
    if len(blob) > LIMIT:
        raise HTTPException(413, "工作区超过 128 MB，请先保留本地数据库副本")
    return blob


def validate(data):
    def require(ok):
        if not ok:
            raise ValueError()
    for t in TABLES:
        require(isinstance(data[t], list))
        for row in data[t]:
            require(isinstance(row["id"], str if t == "revision" else int))
            if t in ("course","task","assignment"):
                require(isinstance(row.get("title" if t == "assignment" else "name"), str))
            if t == "task":
                require(row["minutes"] is None or isinstance(row["minutes"], int))
                require(all(isinstance(s["name"], str) for s in json.loads(row["steps"])))
            if t == "assignment":
                require(row["due"] is None or isinstance(row["due"], int) and abs(row["due"]) < 3000000)
                for source in json.loads(row["sources"]):
                    require(isinstance(source["blocks"], list) and isinstance(source["gaps"], list))
            if t in ("analysis","selfcheck"):
                require(row["status"] in ("ready","review","failed"))
                for field in ("events","issues"):
                    require(isinstance(json.loads(row[field]), list))
                for event in json.loads(row["events"]):
                    require(isinstance(event["summary"], str) and isinstance(event["elapsed"], (float,int)))
                    require(event.get("ms") is None or isinstance(event["ms"], (float,int)))
                result = json.loads(row["result"] or "null")
                if result and t == "analysis":
                    Plan.model_validate(result)
                if result and t == "selfcheck":
                    for item in result["findings"]:
                        require(isinstance(item["requirement"],str) and isinstance(item["basis"],dict))
                        require("file" in item["basis"] and "location" in item["basis"])
            if t == "revision":
                for field in ("changes","incoming","before_state","after_state","selected"):
                    json.loads(row[field] or "null")


def restore(db, blob, folder, confirm):
    try:
        doc = json.loads(blob)
        data = doc["data"]
        digest = hashlib.sha256(encode(data)).hexdigest()
        if doc["format"] != "kexu-1" or doc["checksum"] != digest or set(data) != set(TABLES):
            raise ValueError()
        created = datetime.fromisoformat(doc["created"]).strftime("%Y-%m-%d %H:%M")
        validate(data)
        db.execute("BEGIN IMMEDIATE")
        previous = snapshot(db)
        # Trial inserts check all constraints. The preview always rolls back.
        for t in reversed(TABLES):
            db.execute(f"DELETE FROM {t}")
        for t in TABLES:
            columns = [r["name"] for r in db.execute(f"PRAGMA table_info({t})")]
            if any(set(r) != set(columns) for r in data[t]):
                raise ValueError()
            marks = ",".join("?" for _ in columns)
            db.executemany(f"INSERT INTO {t} VALUES ({marks})",
                           ([r[k] for k in columns] for r in data[t]))
        if not confirm:
            db.rollback()
            return dict(created=created, digest=digest, courses=len(data["course"]),
                        jobs=len(data["assignment"]), tasks=len(data["task"]),
                        runs=len(data["analysis"])+len(data["selfcheck"]))
        if digest != confirm:
            raise HTTPException(409, "文件已更改，请重新选择")
        folder.mkdir(exist_ok=True)
        name = datetime.now().strftime("before-restore-%Y%m%d-%H%M%S-%f.json")
        with (folder / name).open("xb") as f:
            f.write(previous)
        db.execute("DELETE FROM preview")
        return dict(saved=name)
    except OSError:
        raise HTTPException(500, "无法保存恢复前的副本，已取消恢复")
    except (ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError,
            sqlite3.IntegrityError, sqlite3.ProgrammingError):
        raise HTTPException(422, "备份格式不兼容或内容已损坏，当前数据未变动")


def sample(db):
    db.execute("BEGIN IMMEDIATE")
    existing = db.execute("SELECT course FROM assignment WHERE token IN (?,?)",
                          (SAMPLE+"0", SAMPLE+"1")).fetchone()
    if existing:
        return dict(course=existing[0])
    name = "示例 · 创新实践"
    if db.execute("SELECT 1 FROM course WHERE name=?", (name,)).fetchone():
        name += " " + uuid4().hex[:4]
    course = db.execute("INSERT INTO course(name) VALUES (?)", (name,)).lastrowid
    today = (date.today()-date(1970,1,1)).days
    jobs = [
        ("错题回访工具 · 项目报告", 3,
         "提交一份项目报告，说明学生的学习难点、工具的核心功能与界面设计理由。课程学习小结中需描述一次开发中遇到的问题及解决过程。",
         [("说明学生反复做错同类题的原因",20,True),("介绍错题回访流程",35,False),
          ("为报告配上界面截图",20,False),("撰写课程学习小结",30,False)]),
        ("课堂演示与答辩", 7, "准备 5 分钟现场演示，展示错题录入、生成复习计划和完成回访。准备一个备用录屏。",
         [("准备两道示例错题",10,True),("录制备用视频",25,False),("计时试讲并调整节奏",15,False)])]
    for i,(title,days,text,tasks) in enumerate(jobs):
        job = db.execute("INSERT INTO assignment(course,title,due,token,sources) VALUES (?,?,?,?,?)",
                         (course,title,today+days,SAMPLE+str(i),json.dumps(extract(text,[])))).lastrowid
        for name,minutes,done in tasks:
            steps = [dict(name="说明如何录入错题",done=True),dict(name="解释何时安排回访",done=False)] if name=="介绍错题回访流程" else []
            db.execute("INSERT INTO task(job,name,minutes,done,steps) VALUES (?,?,?,?,?)",
                       (job,name,minutes,done,json.dumps(steps)))
    return dict(course=course)


def register(app, database, path):
    @app.get("/api/settings")
    def settings():
        try:
            with client():
                configured = True
        except AnalysisError:
            configured = False
        return dict(app="kexu", version=VERSION, model=MODEL, configured=configured)

    @app.post("/api/settings/test")
    def test_model():
        try:
            with client().with_options(timeout=8) as model:
                models = model.models.list()
                return dict(available=any(m.id == MODEL for m in models.data))
        except AnalysisError as exc:
            raise HTTPException(400, str(exc))
        except Exception as exc:
            reason = "密钥验证失败" if getattr(exc,"status_code",None) in (401,403) else "连接失败，请检查网络或稍后重试"
            raise HTTPException(502, reason)

    @app.post("/api/sample")
    def load_sample():
        with database() as db:
            return sample(db)

    @app.get("/api/backup")
    def backup():
        with database() as db:
            db.execute("BEGIN")
            return Response(snapshot(db), media_type="application/json",
                            headers={"Cache-Control":"no-store","Content-Disposition":"attachment"})

    @app.post("/api/restore")
    def load_backup(file: UploadFile, request: Request):
        blob = file.file.read(LIMIT+1)
        if len(blob)>LIMIT:
            raise HTTPException(413,"备份不能超过 128 MB")
        with database() as db:
            return restore(db,blob,path.parent/"backups",request.headers.get("X-Kexu-Restore"))

