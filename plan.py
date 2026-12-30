"""Structured model output and deterministic checks against the input snapshot."""
import re
from graphlib import CycleError, TopologicalSorter
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints, Field

Text = Annotated[str, StringConstraints(min_length=1)]


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Material(Record):
    source_id: Text
    roles: list[Text]
    gaps: list[Text]


class Evidence(Record):
    block_id: Text
    quote: Text


class Fact(Record):
    id: Text
    kind: Literal["instruction", "template", "rubric", "notice"]
    strength: Literal["required", "conditional", "optional", "suggested", "assessment", "unclear"]
    statement: Text
    condition: Text | None
    status: Literal["active", "disputed", "superseded"]
    replaced_by: Text | None
    evidence: list[Evidence]


class Score(Record):
    fact_id: Text
    parent_fact_id: Text | None
    value: float | None
    unit: Text


class Task(Record):
    estimated_minutes: int | None = Field(default=None, ge=1, le=10080)
    id: Text
    title: Text
    fact_ids: list[Text]
    independent_submission: bool
    steps: list[Text]
    done_when: Text
    depends_on: list[Text]
    priority_reason: Text


class Deadline(Record):
    scope: Text
    raw: Text | None
    fact_ids: list[Text]


class Question(Record):
    id: Text
    question: Text
    reason: Text
    fact_ids: list[Text]


class Plan(Record):
    materials: list[Material]
    facts: list[Fact]
    scores: list[Score]
    tasks: list[Task]
    deadlines: list[Deadline]
    questions: list[Question]
    changes: list[dict]


def compact(text):
    return re.sub(r"\s+", "", text)


def claims_submission(text):
    # Only exempt the uncertain clause, not an assertion elsewhere in the sentence.
    for clause in re.split(r"[，,。；;！\n]", text):
        if not re.search(r"提交|上传|上交|交付", clause):
            continue
        if re.search(r"(已|必须|须|一并|单独)(?:经)?(?:提交|上传|上交|交付)", clause):
            return True
        if not re.search(r"待.{0,8}确认|尚未明确|待定|是否|需.{0,6}确认|未说明|未规定", clause):
            return True
    return False


def apply_known_date(plan):
    """Keep specific milestones and conflicts, remove redundant general date questions."""
    disputed = {f["id"] for f in plan["facts"] if f["status"] == "disputed"}
    questions = []
    for question in plan["questions"]:
        text = question["question"]
        if disputed.intersection(question["fact_ids"]) or re.search(
            r"冲突|不一致|延期|更正|为准|初稿|答辩|汇报|阶段|分别何时|几点|时区|是否相同|是否与|另有|单独的", text
        ):
            questions.append(question)
            continue
        if re.search(r"截止(?:时间|日期|日|期限)|何时截止|什么时候截止|何时提交|什么时候提交", text):
            other = []
            if re.search(r"渠道|平台|邮箱|方式|哪里|何处", text):
                other.append("通过什么渠道提交")
            if re.search(r"材料清单|分别提交|哪些|交付物|单独提交", text):
                other.append("需要提交哪些材料，是否分开提交")
            if not other and not re.search(r"格式|命名|字数|时长|大小|要求|地点|分组|模板|附件", text):
                continue
            if other and not re.search(r"格式|命名|字数|时长|大小|地点|分组|模板", text):
                question["question"] = "？".join(other) + "？"
                question["reason"] = "已填写作业截止日期，仍需确认具体提交要求。"
        questions.append(question)
    plan["questions"] = questions


def positive_delivery(text):
    # Ignore prohibitions even when they contain an otherwise valid delivery verb.
    for clause in re.split(r"[，,。；;！\n]", text):
        if re.search(r"禁止|严禁|不得|不要|不必|无需|不用|不可|不允许|不需要|不提交|不上传|是否|do not|must not", clause, re.I):
            continue
        if re.search(r"提交|上传|上交|交付|递交|交到|另交|submit|upload", clause, re.I):
            return True
    return False


def verify_evidence(plan, sources):
    blocks = {b["block_id"]: b["text"] for s in sources for b in s["blocks"]}
    facts = {f.id: f for f in plan.facts}
    for fact in plan.facts:
        if not fact.evidence:
            yield f"{fact.id} 缺少引文"
        for ref in fact.evidence:
            if not ref.quote.strip() or ref.quote not in blocks.get(ref.block_id, ""):
                yield f"{fact.id} 的引文与 {ref.block_id} 不匹配"
    for task in plan.tasks:
        linked = [facts[k] for k in task.fact_ids if k in facts]
        if not linked or any(f.status != "active" for f in linked):
            yield f"{task.id} 需要关联有效事实"
        if linked and all(f.kind == "rubric" for f in linked) and claims_submission(task.done_when):
            yield f"{task.id} 仅有评分依据，自查标准只能写准备完成，提交方式列为待确认"
        if task.independent_submission and not any(
            f.kind in ("instruction", "notice") and f.strength in ("required", "conditional")
            and any(positive_delivery(e.quote) for e in f.evidence)
            for f in linked
        ):
            yield f"{task.id} 缺少独立交付的明确指令"
    for score in plan.scores:
        fact = facts.get(score.fact_id)
        if not fact or fact.kind != "rubric":
            yield f"{score.fact_id} 缺少评分依据"
        elif score.value is not None:
            numbers = re.findall(r"-?\d+(?:\.\d+)?", " ".join(e.quote for e in fact.evidence))
            if score.value not in map(float, numbers):
                yield f"{score.fact_id} 分值与引文不一致"


def check_coverage(plan, sources):
    expected = {s["source_id"] for s in sources}
    if {m.source_id for m in plan.materials} != expected or len(plan.materials) != len(expected):
        yield "材料编号未完整对应输入"
    if not plan.tasks and not plan.questions:
        yield "缺少任务和待确认问题"
    linked = {key for task in plan.tasks for key in task.fact_ids}
    linked.update(key for row in plan.questions + plan.deadlines for key in row.fact_ids)
    parents = {s.parent_fact_id for s in plan.scores}
    score_ids = {s.fact_id for s in plan.scores}
    for fact in plan.facts:
        if fact.status == "active" and fact.id not in linked | parents:
            yield f"{fact.id} 未关联任务或问题"
        if fact.kind == "rubric" and fact.id not in score_ids:
            yield f"{fact.id} 未列入评分项"
    facts = {f.id: f for f in plan.facts}
    for source in sources:
        referenced = {e.block_id for f in plan.facts for e in f.evidence}
        for block in source["blocks"]:
            if (re.match(r"^\d+\.\d+\s+", block["text"]) or re.search(
                r"须提交|必须|不得|截止|功能实现截图", block["text"]
            )) and block["block_id"] not in referenced:
                yield f"请核对未引用的要求 {block['block_id']}"
        for rubric in source["rubrics"]:
            for item in rubric["items"]:
                def matches(key, label):
                    fact = facts.get(key)
                    return fact and any(
                        e.block_id.startswith(source["source_id"] + "-") and compact(label) in compact(e.quote)
                        for e in fact.evidence
                    )
                found = [s for s in plan.scores if matches(s.fact_id, item["name"])
                         and matches(s.parent_fact_id, item["group"]) and s.value == item["points"]
                         and s.unit == "分" and any(s.fact_id in t.fact_ids for t in plan.tasks)]
                if len(found) != 1:
                    yield f"评分细项遗漏、重复或归属有误：{item['group']} / {item['name']}"


def check_conflicts(plan, sources):
    facts = {f.id: f for f in plan.facts}
    if plan.changes:
        yield "首次分析 changes 必须为空"
    for row in plan.tasks + plan.questions + plan.deadlines:
        if set(row.fact_ids) - facts.keys():
            yield "存在无效事实引用"
    for f in plan.facts:
        if f.status == "disputed" and not any(f.id in q.fact_ids for q in plan.questions):
            yield f"{f.id} 有冲突，需列为待确认问题"
        if f.status == "superseded" and (f.replaced_by not in facts or facts[f.replaced_by].status != "active"):
            yield f"{f.id} 缺少有效的更正依据"
    for deadline in plan.deadlines:
        refs = [facts[k] for k in deadline.fact_ids if k in facts]
        if deadline.raw and not any(f.status == "active" and deadline.raw in e.quote for f in refs for e in f.evidence):
            yield f"{deadline.scope} 日期缺少有效原文"
        if deadline.raw and any(f.status == "disputed" for f in refs):
            yield f"{deadline.scope} 存在日期冲突，请留空并提问"
    for scope in {d.scope for d in plan.deadlines}:
        if len({d.raw for d in plan.deadlines if d.scope == scope and d.raw}) > 1:
            yield f"{scope} 出现多个截止时间，请核对适用范围"
    for score in plan.scores:
        children = [s for s in plan.scores if s.parent_fact_id == score.fact_id]
        if children and score.value is not None and all(
            s.value is not None and s.unit == score.unit == "分" for s in children
        ) and abs(sum(s.value for s in children) - score.value) > 1e-6:
            yield f"{score.fact_id} 子项分值合计与上级不一致，请回查原文"


def check_dependencies(plan, sources):
    for rows in (plan.tasks, plan.questions, plan.facts):
        if len({row.id for row in rows}) != len(rows):
            yield "同一集合出现重复 ID"
    if len({task.title.strip() for task in plan.tasks}) != len(plan.tasks):
        yield "任务标题重复，请合并或区分"
    tasks = {task.id: task.depends_on for task in plan.tasks}
    scores = {s.fact_id: [s.parent_fact_id] if s.parent_fact_id else [] for s in plan.scores}
    if len(scores) != len(plan.scores):
        yield "评分项 ID 重复"
    for graph in (tasks, scores):
        for key, refs in graph.items():
            if set(refs) - graph.keys():
                yield f"{key} 存在无效依赖或父项"
        try:
            list(TopologicalSorter(graph).static_order())
        except CycleError:
            yield "存在循环依赖"


CHECKS = (verify_evidence, check_coverage, check_conflicts, check_dependencies)
