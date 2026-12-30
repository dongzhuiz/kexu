import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import date, timedelta
from pathlib import Path
from uuid import uuid4
from time import monotonic, time

from fastapi import BackgroundTasks, FastAPI, Form, HTTPException, Request, UploadFile
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from materials import extract
import revisions
import workspace_tools
from agent import AnalysisError, analyze
from selfcheck import review_work
from plan import apply_known_date, claims_submission

ROOT = Path(__file__).resolve().parent
DB = Path(os.getenv("KEXU_DB", ROOT / "data" / "kexu.sqlite3"))
DB.parent.mkdir(parents=True, exist_ok=True)
app = FastAPI(title="课序")
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])


@contextmanager
def database():
    connection = sqlite3.connect(DB, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        with connection:
            yield connection
    finally:
        connection.close()


with database() as db:
    db.executescript("""
        CREATE TABLE IF NOT EXISTS course(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
        CREATE TABLE IF NOT EXISTS preview(
            token TEXT PRIMARY KEY, sources TEXT NOT NULL, created INTEGER DEFAULT (unixepoch())
        );
        CREATE TABLE IF NOT EXISTS assignment(
            id INTEGER PRIMARY KEY, course INTEGER NOT NULL REFERENCES course(id),
            title TEXT NOT NULL, due INTEGER, token TEXT UNIQUE NOT NULL, sources TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS task(
            id INTEGER PRIMARY KEY, job INTEGER NOT NULL REFERENCES assignment(id),
            name TEXT NOT NULL, done INTEGER DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS analysis(
            id INTEGER PRIMARY KEY, job INTEGER NOT NULL REFERENCES assignment(id),
            status TEXT NOT NULL, events TEXT DEFAULT '[]', result TEXT,
            issues TEXT DEFAULT '[]', applied INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS analysis_job ON analysis(job,id);
        CREATE TABLE IF NOT EXISTS selfcheck(
            id INTEGER PRIMARY KEY, job INTEGER NOT NULL REFERENCES assignment(id),
            started REAL NOT NULL, status TEXT NOT NULL, events TEXT DEFAULT '[]',
            result TEXT, issues TEXT DEFAULT '[]', token TEXT UNIQUE, sources TEXT NOT NULL
        );
        UPDATE selfcheck SET status='failed', issues='["服务中断，请重新自查"]' WHERE status='running';
        UPDATE analysis SET status='failed', issues='["服务中断，请重新分析"]' WHERE status='running';
    """)
    columns = {r["name"] for r in db.execute("PRAGMA table_info(task)")}
    if "finding_key" not in columns:
        db.execute("ALTER TABLE task ADD COLUMN finding_key TEXT")
    if "steps" not in columns:
        db.execute("ALTER TABLE task ADD COLUMN steps TEXT NOT NULL DEFAULT '[]'")
    if "original" not in columns:
        db.execute("ALTER TABLE task ADD COLUMN original TEXT")
    if "position" not in columns:
        db.execute("ALTER TABLE task ADD COLUMN position INTEGER")
    if "minutes" not in columns:
        db.execute("ALTER TABLE task ADD COLUMN minutes INTEGER")
    if "cancelled" not in columns:
        db.execute("ALTER TABLE task ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0")
    revisions.initialize(db)
    if "started" not in {r["name"] for r in db.execute("PRAGMA table_info(analysis)")}:
        db.execute("ALTER TABLE analysis ADD COLUMN started REAL")


class Course(BaseModel):
    name: str = Field(max_length=32)


class Assignment(BaseModel):
    token: str
    course: int
    title: str = Field(max_length=80)
    due: date | None = None
    tasks: list[str] = Field(default_factory=list, max_length=2000)
    accept_gaps: bool = False


class Completion(BaseModel):
    done: bool
    step: int | None = None
    step_name: str | None = None


class TaskEdit(BaseModel):
    name: str
    steps: list[str] = Field(default_factory=list, max_length=500)
    minutes: int | None = Field(default=None, ge=1, le=10080)


def task_content(edit, previous=()):
    name = edit.name.strip()
    names = [line.strip() for line in edit.steps if line.strip()]
    if not name or len(set(names)) != len(names):
        raise HTTPException(422, "请填写任务名称，并检查是否有重复步骤")
    progress = {step["name"]: step for step in previous}
    return name, [progress.get(line, dict(name=line, done=False)) for line in names]


@app.get("/api/workspace")
def workspace():
    with database() as db:
        db.execute("BEGIN")
        courses = db.execute("SELECT id,name FROM course ORDER BY id").fetchall()
        jobs = {row["id"]: dict(row, tasks=[]) for row in db.execute(
            "SELECT id,course,title,due FROM assignment ORDER BY id")}
        for job in jobs.values():
            job["cancelled"] = []
        for row in db.execute("SELECT * FROM task ORDER BY finding_key IS NOT NULL,position IS NULL,position,id"):
            group = "cancelled" if row["cancelled"] else "tasks"
            jobs[row["job"]][group].append(dict(
                id=row["id"], name=row["name"], original=row["original"], minutes=row["minutes"],
                findingKey=row["finding_key"],
                cancelled=bool(row["cancelled"]), steps=json.loads(row["steps"]), done=bool(row["done"])))
        for row in db.execute("""SELECT job,result FROM analysis WHERE id IN
            (SELECT max(id) FROM analysis WHERE status IN ('ready','review') GROUP BY job)"""):
            plan = json.loads(row["result"] or "null")
            if not plan:
                continue
            tasks = jobs[row["job"]]["tasks"]
            by_name = {t["original"] or t["name"]: t for t in tasks}
            mapped = {item["id"]: by_name.get(item["title"].strip()) for item in plan["tasks"]}
            for item in plan["tasks"]:
                task = mapped[item["id"]]
                if task:
                    task["dependencies"] = [mapped[k]["id"] for k in item["depends_on"] if mapped.get(k)]
                    task["suggestedMinutes"] = item.get("estimated_minutes")
        runs = db.execute("SELECT (SELECT count(*) FROM analysis) + (SELECT count(*) FROM selfcheck)").fetchone()[0]
        return dict(courses=[dict(row) for row in courses], jobs=list(jobs.values()), runs=runs)


@app.post("/api/courses")
def create_course(course: Course):
    name = course.name.strip()
    if not name:
        raise HTTPException(422, "请输入课程名称")
    with database() as db:
        cursor = db.execute("INSERT OR IGNORE INTO course(name) VALUES (?)", (name,))
        if not cursor.rowcount:
            raise HTTPException(409, "该课程已存在，请从列表选择")
        return dict(id=cursor.lastrowid, name=name)


@app.post("/api/preview")
def preview(text: str = Form(""), files: list[UploadFile] = []):
    sources = extract(text, files)
    token = None
    with database() as db:
        db.execute("DELETE FROM preview WHERE created < unixepoch()-86400")
        if any(source["blocks"] for source in sources):
            token = uuid4().hex
            db.execute("INSERT INTO preview(token,sources) VALUES (?,?)",
                       (token, json.dumps(sources, ensure_ascii=False)))
    return dict(token=token, sources=sources)


@app.post("/api/assignments")
def save_assignment(form: Assignment):
    title = form.title.strip()
    if not title:
        raise HTTPException(422, "请填写作业名称")
    due = (form.due - date(1970, 1, 1)).days if form.due else None
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        previous = db.execute("SELECT id FROM assignment WHERE token=?", (form.token,)).fetchone()
        if previous:
            return dict(id=previous["id"])
        row = db.execute("SELECT sources FROM preview WHERE token=?", (form.token,)).fetchone()
        if not row:
            raise HTTPException(409, "预览已失效，请重新读取材料")
        if not db.execute("SELECT 1 FROM course WHERE id=?", (form.course,)).fetchone():
            raise HTTPException(422, "请选择所属课程")
        if not form.accept_gaps and any(s["gaps"] for s in json.loads(row["sources"])):
            raise HTTPException(409, "存在未读取的内容，请确认后继续")
        job = db.execute("INSERT INTO assignment(course,title,due,token,sources) VALUES (?,?,?,?,?)",
                         (form.course, title, due, form.token, row["sources"])).lastrowid
        db.executemany("INSERT INTO task(job,name) VALUES (?,?)",
                       [(job, name.strip()) for name in form.tasks if name.strip()])
        db.execute("DELETE FROM preview WHERE token=?", (form.token,))
        return dict(id=job)


@app.get("/api/assignments/{job_id}")
def get_assignment(job_id: int):
    with database() as db:
        row = db.execute("SELECT * FROM assignment WHERE id=?", (job_id,)).fetchone()
        if not row:
            raise HTTPException(404, "找不到作业")
        return dict(id=job_id, title=row["title"], course=row["course"], due=row["due"],
                    sources=json.loads(row["sources"]))


class AssignmentEdit(BaseModel):
    title: str = Field(max_length=80)
    due: date | None


@app.put("/api/courses/{course_id}")
def rename_course(course_id: int, form: Course):
    if not form.name.strip():
        raise HTTPException(422, "请输入课程名称")
    with database() as db:
        updated = db.execute("UPDATE OR IGNORE course SET name=? WHERE id=?", (form.name.strip(), course_id))
        if not updated.rowcount:
            raise HTTPException(409, "课程已删除或名称重复")
    return {"ok": True}


@app.put("/api/assignments/{job_id}")
def edit_assignment(job_id: int, form: AssignmentEdit):
    if not form.title.strip():
        raise HTTPException(422, "请输入作业名称")
    due = (form.due - date(1970, 1, 1)).days if form.due else None
    with database() as db:
        if not db.execute("UPDATE assignment SET title=?, due=? WHERE id=?",
                          (form.title.strip(), due, job_id)).rowcount:
            raise HTTPException(404, "找不到作业")
    return {"ok": True}


def remove_job(db, job_id):
    if db.execute("""SELECT 1 FROM analysis WHERE job=? AND status='running'
                     UNION ALL SELECT 1 FROM selfcheck WHERE job=? AND status='running'""",
                  (job_id,job_id)).fetchone():
        raise HTTPException(409, "作业仍在分析，请完成后再删除")
    db.execute("DELETE FROM selfcheck WHERE job=?", (job_id,))
    db.execute("DELETE FROM revision WHERE job=?", (job_id,))
    db.execute("DELETE FROM analysis WHERE job=?", (job_id,))
    db.execute("DELETE FROM task WHERE job=?", (job_id,))
    db.execute("DELETE FROM assignment WHERE id=?", (job_id,))


@app.delete("/api/assignments/{job_id}")
def delete_assignment(job_id: int):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        remove_job(db, job_id)
    return {"ok": True}


@app.delete("/api/courses/{course_id}")
def delete_course(course_id: int, count: int):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        jobs = db.execute("SELECT id FROM assignment WHERE course=?", (course_id,)).fetchall()
        if len(jobs) != count:
            raise HTTPException(409, "课程中的作业数量已变化，请刷新后核对")
        for job in jobs:
            remove_job(db, job["id"])
        db.execute("DELETE FROM course WHERE id=?", (course_id,))
    return {"ok": True}


@app.post("/api/assignments/{job_id}/tasks")
def add_task(job_id: int, edit: TaskEdit):
    name, steps = task_content(edit)
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM assignment WHERE id=?", (job_id,)).fetchone():
            raise HTTPException(404, "找不到作业")
        if db.execute("SELECT 1 FROM task WHERE job=? AND name=?", (job_id, name)).fetchone():
            raise HTTPException(409, "已有同名任务，请换一个名称")
        task_id = db.execute("INSERT INTO task(job,name,steps,minutes) VALUES (?,?,?,?)",
                             (job_id, name, json.dumps(steps),edit.minutes)).lastrowid
    return dict(id=task_id, name=name, steps=steps, minutes=edit.minutes, done=False)


@app.delete("/api/assignments/{job_id}/tasks/{task_id}")
def delete_task(job_id: int, task_id: int):
    with database() as db:
        db.execute("DELETE FROM task WHERE job=? AND id=?", (job_id, task_id))
    return {"ok": True}


@app.put("/api/assignments/{job_id}/order")
def reorder(job_id: int, ids: list[int]):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        current = {r["id"] for r in db.execute("SELECT id FROM task WHERE job=? AND cancelled=0", (job_id,))}
        if len(ids) != len(current) or set(ids) != current:
            raise HTTPException(409, "任务已变化，请刷新后重新排序")
        db.executemany("UPDATE task SET position=? WHERE id=?", enumerate(ids))
    return {"ok": True}


@app.put("/api/assignments/{job_id}/tasks/{task_id}")
def edit_task(job_id: int, task_id: int, edit: TaskEdit):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM task WHERE job=? AND id=?", (job_id, task_id)).fetchone()
        if not row:
            raise HTTPException(404, "找不到任务")
        name, steps = task_content(edit, json.loads(row["steps"]))
        if db.execute("SELECT 1 FROM task WHERE job=? AND id<>? AND name=?", (job_id, task_id, name)).fetchone():
            raise HTTPException(409, "已有同名任务，请换一个名称")
        done = all(s["done"] for s in steps) if steps else row["done"]
        minutes = edit.minutes if "minutes" in edit.model_fields_set else row["minutes"]
        db.execute("UPDATE task SET original=coalesce(original,name),name=?,steps=?,done=?,minutes=? WHERE id=?",
                   (name, json.dumps(steps), done, minutes, task_id))
        return dict(name=name, steps=steps, done=bool(done), minutes=minutes, original=row["original"] or row["name"])


@app.patch("/api/assignments/{job_id}/tasks/{task_id}")
def complete(job_id: int, task_id: int, form: Completion):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT steps FROM task WHERE job=? AND id=?", (job_id, task_id)).fetchone()
        if not row:
            raise HTTPException(404, "找不到任务")
        steps = json.loads(row["steps"])
        if form.step is None:
            for step in steps:
                step["done"] = form.done
        else:
            if not 0 <= form.step < len(steps) or steps[form.step]["name"] != form.step_name:
                raise HTTPException(409, "步骤已修改，请刷新后重试")
            steps[form.step]["done"] = form.done
        done = all(s["done"] for s in steps) if steps else form.done
        db.execute("UPDATE task SET done=?,steps=? WHERE id=?", (done, json.dumps(steps), task_id))
        return dict(done=done, steps=steps)


def run_analysis(run_id, sources, due, submitted=None):
    table = "analysis" if submitted is None else "selfcheck"
    events = []
    started = monotonic()

    def report(summary, start=None, meta=None):
        events.append(dict(summary=summary, elapsed=round(monotonic()-started, 2), meta=meta,
                           ms=round((monotonic()-start)*1000) if start else None))
        with database() as db:
            db.execute(f"UPDATE {table} SET events=? WHERE id=?", (json.dumps(events), run_id))

    plan = None
    status = "failed"
    try:
        report(f"载入 {len(sources)} 份材料")
        if submitted is None:
            result = analyze(sources, report, due=due)
            plan = result["plan"]
            issues = result["errors"]
        else:
            plan = review_work(sources, submitted, report)
            issues = []
        status = "review" if issues else "ready"
    except AnalysisError as exc:
        issues = [str(exc)]
    except Exception as exc:
        messages = {401: "密钥验证失败，请检查 .env 与 API 平台",
                    402: "账户余额不足", 429: "请求过于频繁，请稍后重试",
                    400: "模型请求参数不兼容，请检查模型配置", 404: "请核对模型名称及 API 地址"}
        issues = [messages.get(getattr(exc, "status_code", None), "分析失败，请检查网络与服务配置后重试")]
    report({"ready": "校验完成", "review": "仍有内容待核对", "failed": "分析失败"}[status])
    with database() as db:
        db.execute(f"UPDATE {table} SET status=?,result=?,issues=? WHERE id=?",
                   (status, json.dumps(plan), json.dumps(issues), run_id))


@app.post("/api/assignments/{job_id}/selfchecks")
def start_check(job_id: int, form: revisions.Preview, background: BackgroundTasks, request: Request):
    if request.headers.get("origin") not in (None, str(request.base_url).rstrip("/")):
        raise HTTPException(403, "请从本地工作台发起自查")
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        job = db.execute("SELECT sources FROM assignment WHERE id=?", (job_id,)).fetchone()
        if not job:
            raise HTTPException(404, "找不到作业")
        existing = db.execute("SELECT id FROM selfcheck WHERE job=? AND token=?", (job_id,form.token)).fetchone()
        if existing:
            return dict(id=existing["id"])
        if db.execute("SELECT 1 FROM selfcheck WHERE job=? AND status='running'", (job_id,)).fetchone():
            raise HTTPException(409, "本次自查仍在运行，请稍后再试")
        preview = db.execute("SELECT sources FROM preview WHERE token=?", (form.token,)).fetchone()
        if not preview:
            raise HTTPException(409, "预览已失效，请重新读取成果")
        run_id = db.execute("""INSERT INTO selfcheck(job,started,status,token,sources)
                               VALUES (?,?,'running',?,?)""", (job_id,time(),form.token,job["sources"])).lastrowid
        db.execute("DELETE FROM preview WHERE token=?", (form.token,))
    background.add_task(run_analysis, run_id, json.loads(job["sources"]), None, json.loads(preview["sources"]))
    return dict(id=run_id)


def finding_key(item):
    # A single quotation can describe several independently checked requirements.
    basis = item["basis"]
    return json.dumps([basis["file"], basis["location"],
                       "".join(item["requirement"].split()).strip("。.!！")], ensure_ascii=False)


def check_result(raw):
    result = json.loads(raw) if raw else None
    if result:
        for item in result["findings"]:
            item["key"] = finding_key(item)
    return result


class FindingChange(BaseModel):
    indices: list[int] = Field(min_length=1)
    operation: str
    task_id: int | None = None


@app.post("/api/assignments/{job_id}/selfchecks/{run_id}/actions")
def change_findings(job_id: int, run_id: int, change: FindingChange):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        record = db.execute("""SELECT s.result FROM selfcheck s JOIN assignment a ON a.id=s.job
            WHERE s.id=? AND s.job=? AND s.sources=a.sources""", (run_id, job_id)).fetchone()
        if not record or not record["result"]:
            raise HTTPException(409, "自查结果已失效，请重新自查")
        result = json.loads(record["result"])
        tasks = db.execute("SELECT * FROM task WHERE job=?", (job_id,)).fetchall()
        keys = {t["finding_key"] for t in tasks}
        names = {t["name"] for t in tasks}
        added = []
        for index in change.indices:
            if not 0 <= index < len(result["findings"]):
                raise HTTPException(422, "找不到该建议")
            item = result["findings"][index]
            name = (item.get("action") or "").strip()
            key = finding_key(item)
            if not name or item["status"] == "found":
                raise HTTPException(422, "该项没有待办建议")
            if change.operation in ("ignore", "restore"):
                item["ignored"] = change.operation == "ignore"
            elif change.operation == "add":
                if item.get("ignored") or key in keys or name in names:
                    continue
                task_id = db.execute("INSERT INTO task(job,name,finding_key) VALUES (?,?,?)",
                                     (job_id, name, key)).lastrowid
                added.append(dict(id=task_id, name=name, findingKey=key, steps=[], done=False))
                keys.add(key)
                names.add(name)
            elif change.operation == "undo":
                removed = db.execute("""DELETE FROM task WHERE job=? AND id=? AND finding_key=?
                    AND name=? AND original IS NULL AND done=0 AND cancelled=0 AND steps='[]'""",
                    (job_id, change.task_id, key, name))
                if not removed.rowcount:
                    raise HTTPException(409, "任务已变动，请到任务清单查看")
            else:
                raise HTTPException(422, "操作无效")
        if change.operation in ("ignore", "restore"):
            db.execute("UPDATE selfcheck SET result=? WHERE id=?", (json.dumps(result), run_id))
    return {"added": added}


@app.get("/api/assignments/{job_id}/selfchecks")
def check_results(job_id: int):
    with database() as db:
        records = db.execute("""SELECT s.*,s.sources<>a.sources AS outdated FROM selfcheck s
                                JOIN assignment a ON a.id=s.job WHERE job=? ORDER BY s.id DESC""", (job_id,))
        return [dict(id=r["id"],started=r["started"],status=r["status"],outdated=bool(r["outdated"]),
                     issues=json.loads(r["issues"]), result=check_result(r["result"]),
                     stage=next((e["summary"] for e in reversed(json.loads(r["events"]))),"正在准备"))
                for r in records]


@app.get("/api/dashboard")
@app.get("/api/assignments/{job_id}/dashboard")
def dashboard(job_id: int | None = None):
    with database() as db:
        records = db.execute("""
            WITH runs AS (
                SELECT id,job,'拆解' kind,started,status,events,issues,result FROM analysis
                UNION ALL SELECT id,job,'自查',started,status,events,issues,NULL FROM selfcheck
            )
            SELECT runs.*,a.title,c.name course,c.id course_id FROM runs
            JOIN assignment a ON a.id=runs.job JOIN course c ON c.id=a.course
            WHERE ? IS NULL OR runs.job=? ORDER BY started DESC,runs.id DESC
        """, (job_id,job_id))
        history = []
        for row in records:
            issues = current_issues(row, json.loads(row["result"] or "null"))
            status = "ready" if row["status"] == "review" and not issues else row["status"]
            history.append(dict(id=row["id"], job=row["job"], course=row["course"], course_id=row["course_id"],
                                title=row["title"], kind=row["kind"], started=row["started"], status=status,
                                events=json.loads(row["events"]), issues=issues))
        return history


@app.post("/api/assignments/{job_id}/analyze")
def start_analysis(job_id: int, background: BackgroundTasks, request: Request):
    if request.headers.get("origin") not in (None, str(request.base_url).rstrip("/")):
        raise HTTPException(403, "请从本地工作台发起分析")
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        job = db.execute("SELECT sources,due FROM assignment WHERE id=?", (job_id,)).fetchone()
        if not job:
            raise HTTPException(404, "找不到作业")
        running = db.execute("SELECT id FROM analysis WHERE job=? AND status='running'", (job_id,)).fetchone()
        if running:
            return dict(id=running["id"])
        run_id = db.execute("INSERT INTO analysis(job,status,started) VALUES (?,'running',?)", (job_id,time())).lastrowid
    due = None if job["due"] is None else (date(1970, 1, 1) + timedelta(days=job["due"])).isoformat()
    background.add_task(run_analysis, run_id, json.loads(job["sources"]), due)
    return dict(id=run_id)


def current_issues(row, plan):
    issues = json.loads(row["issues"])
    if plan and row["status"] == "review":
        obsolete = {f"{t['id']} 仅有评分依据，自查标准只能写准备完成，提交方式列为待确认"
                    for t in plan["tasks"] if not claims_submission(t["done_when"])}
        issues = [issue for issue in issues if issue not in obsolete]
    return issues


@app.get("/api/assignments/{job_id}/analysis")
def latest_analysis(job_id: int):
    with database() as db:
        row = db.execute("""SELECT a.*, b.due FROM analysis a JOIN assignment b ON a.job=b.id
                            WHERE a.job=? ORDER BY a.id DESC LIMIT 1""", (job_id,)).fetchone()
        if not row:
            return None
        plan = json.loads(row["result"] or "null")
        issues = current_issues(row, plan)
        status = row["status"]
        if plan:
            if row["due"] is not None:
                apply_known_date(plan)
            if status == "review" and not issues:
                status = "ready"
        elapsed = time() - row["started"] if status == "running" and row["started"] else None
        changed = db.execute("""SELECT 1 FROM revision WHERE job=? AND selected IS NOT NULL
                                AND undone=0 AND created>?""", (job_id, row["started"] or 0)).fetchone()
        return dict(id=row["id"], status=status, events=json.loads(row["events"]), elapsed=elapsed,
                    issues=issues, plan=plan, outdated=bool(changed),
                    applied=bool(row["applied"]))


class TaskSelection(BaseModel):
    indices: list[int]
    reviewed: bool = False
    edits: dict[int, TaskEdit] = Field(default_factory=dict)


@app.post("/api/assignments/{job_id}/analysis/{run_id}/apply")
def apply_analysis(job_id: int, run_id: int, selection: TaskSelection | None = None):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM analysis WHERE job=? ORDER BY id DESC LIMIT 1", (job_id,)).fetchone()
        if not row or row["id"] != run_id or row["status"] not in ("ready", "review"):
            raise HTTPException(409, "请先核对最新分析结果")
        if db.execute("""SELECT 1 FROM revision WHERE job=? AND selected IS NOT NULL AND undone=0
                         AND created>?""", (job_id,row["started"] or 0)).fetchone():
            raise HTTPException(409, "补充通知已生效，请重新分析后再导入")
        plan = json.loads(row["result"] or "null")
        if not plan or not plan["tasks"]:
            raise HTTPException(409, "没有可保存的任务")
        if row["status"] == "review" and current_issues(row, plan) and not (selection and selection.reviewed):
            raise HTTPException(409, "请先核对选中的任务")
        tasks = plan["tasks"]
        indices = set(selection.indices) if selection else set(range(len(tasks)))
        if not indices or not indices.issubset(range(len(tasks))):
            raise HTTPException(422, "请选择有效任务")
        rows = db.execute("SELECT name,original FROM task WHERE job=?", (job_id,)).fetchall()
        existing = {r["name"] for r in rows}
        originals = {r["original"] or r["name"] for r in rows}
        titles = {t["title"].strip() for t in tasks}
        added = 0
        for i, task in enumerate(tasks):
            title = task["title"].strip()
            if i not in indices or title in originals:
                continue
            edit = selection.edits.get(i) if selection else None
            name, steps = task_content(edit or TaskEdit(name=title))
            if name in existing:
                raise HTTPException(409, f"已有同名任务「{name}」，请调整名称")
            db.execute("INSERT INTO task(job,name,original,steps) VALUES (?,?,?,?)",
                       (job_id, name, title, json.dumps(steps)))
            existing.add(name)
            originals.add(title)
            added += 1
        applied = titles <= originals
        db.execute("UPDATE analysis SET applied=? WHERE id=?", (applied, run_id))
    return dict(applied=applied, added=added)


revisions.register(app, database)
workspace_tools.register(app, database, DB)
app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8765)

