const toolLabels = {
  search_materials:["检索材料","查找其他材料中的相关要求"],
  read_context:["阅读上下文","核对章节、条件和例外"],
  read_table:["读取表格","还原表头层级和关联内容"],
  verify_evidence:["原文核验","检查引文位置与内容"],
  check_coverage:["完整性检查","查找遗漏的要求和关联任务"],
  check_conflicts:["冲突检查","检查日期和新旧要求"],
  check_dependencies:["依赖检查","检查循环依赖和无效引用"],
  schema:["结构检查","核对返回字段"],
  review_evidence:["自查引文核验","核对要求和成果两侧的原文"]
};
const runLabels = {ready:"已完成",running:"运行中",review:"待核对",failed:"运行中断"};
const findingLabels = {missing:"待补充",manual:"人工确认",found:"已找到"};

function auditPage(job) {
  main.innerHTML = header("提交前自查") +
    `<div class="line audit-nav"><a class="blue" href="#/job/id${job.id}">${icon("prev")}${escapeText(job.title)}</a>
    <a class="blue" href="#/dashboard">仪表盘 ›</a></div>
    <div class="audit"></div>`;
  const root = main.querySelector(".audit");
  checkPage(job,root);
}

function runTime(run) {
  return run.started ? new Date(run.started*1000).toLocaleString("zh-CN") : "早期记录";
}

function eventInfo(event) {
  const meta = event.meta || {};
  const name = meta.name || event.summary.split(" · ")[0];
  const tool = Object.hasOwn(toolLabels,name) ? toolLabels[name] : null;
  const title = tool ? tool[0] : event.summary;
  const notes = [];
  if (tool) notes.push(tool[1],event.summary);
  if (meta.model) notes.push([meta.model,meta.result].filter(Boolean).join(" · "));
  if (meta.target) notes.push("检索对象 · " + meta.target);
  if (meta.matches?.length) notes.push("命中片段 · " + meta.matches.join("、"));
  for (const text of meta.resolved || []) notes.push("本轮未再检出 · " + text);
  for (const text of meta.remaining || []) notes.push("仍需核对 · " + text);
  for (const text of meta.issues || []) notes.push(text);
  if (meta.kind === "diff" && !notes.length) notes.push("本轮未发现校验错误");
  const timing = event.ms == null ? "" : " · 耗时 " + (event.ms || "不足 1") + " ms";
  const detail = notes.map(note => `<p class="hint">${escapeText(note)}</p>`).join("");
  const label = `<b>${escapeText(title)}</b> <small>+${event.elapsed} s${timing}</small>`;
  return `<li>${detail ? `<details ${meta.kind === "diff" ? "open" : ""}><summary>${label}</summary>${detail}</details>` : label}</li>`;
}

function runMetrics(run) {
  const events = run.events;
  const legacy = events.every(e => !e.meta);
  const models = events.filter(e => legacy ? /^(生成初稿|第 \d+ 轮定向修正)/.test(e.summary) : e.meta?.kind === "model");
  const tools = events.filter(e => /^(read_table|search_materials|read_context) ·/.test(e.summary));
  const checks = events.filter(e => e.meta?.kind === "check" || /^(verify_evidence|check_)|输出结构需要修正/.test(e.summary));
  const repairs = new Set(events.filter(e => /定向修正|校正自查引文/.test(e.summary)).map(e => e.summary));
  return {legacy,models:models.length,tools:tools.length,checks:checks.length,repairs:repairs.size};
}

function runView(run) {
  const events = run.events;
  const replay = events.find(e => e.meta?.kind === "replay");
  const elapsed = replay ? Number(replay.meta.duration) : run.status === "running" && run.started ?
    Math.max(0,Date.now()/1000-run.started) : events.at(-1)?.elapsed;
  const {legacy,models,tools,checks,repairs} = runMetrics(run);
  const metrics = [[legacy ? "生成记录" : "模型请求",models],["材料检索",tools],
    ["校验次数",checks],["修正轮次",repairs]];
  return `<section class="panel"><a class="blue run-origin" href="#/${run.kind === "自查" ? "selfcheck" : "job"}/id${run.job}">${escapeText(run.course)} · ${escapeText(run.title)} ›</a>
    <div class="line"><h2>${replay ? "模拟回放 · " : ""}${run.kind} · ${runLabels[run.status]}</h2>
      <small>${elapsed == null ? "" : "用时 " + elapsed.toFixed(1) + " 秒"}</small></div>
    <div class="metrics">${metrics.map(([name,count]) => `<div><strong>${count}</strong><small>${name}</small></div>`).join("")}</div>
    ${legacy ? '<p class="hint">旧版记录仅统计生成事件，模型请求数未单独记录。</p>' : ""}
    ${run.issues.map(text => `<p class="warning">${escapeText(text)}</p>`).join("")}</section>
    <section class="panel"><h2>${replay ? "回放时间线（本机耗时）" : "执行时间线"}</h2><ol class="timeline">${events.map(eventInfo).join("")}</ol></section>`;
}

async function dashboardPage() {
  main.innerHTML = header("智能体仪表盘") + `<div class="audit dashboard">
    <section class="panel overview"></section>
    <section class="panel"><div class="line"><h2>运行记录</h2>
      <select aria-label="筛选课程" id="scope"><option value="">全部课程</option>
      ${state.courses.map((name,i) => `<option value="${state.courseIds[i]}">${escapeText(name)}</option>`).join("")}</select>
    </div><select aria-label="选择运行记录" id="run-list"></select><p class="hint" hidden>暂无拆解或自查记录</p></section>
    <div class="report">读取中…</div></div>`;
  const root = main.querySelector(".dashboard");
  const scope = root.querySelector("#scope");
  const list = root.querySelector("#run-list");
  const report = root.querySelector(".report");
  let records = [];
  const key = run => run.kind + run.id;
  function display() {
    const run = records.find(item => key(item) === list.value);
    if (!run) {
      report.replaceChildren();
      return;
    }
    const previous = [...report.querySelectorAll("li")].map(li => li.querySelector("details")?.open);
    report.innerHTML = runView(run);
    report.querySelectorAll("li").forEach((li,i) => {
      const details = li.querySelector("details");
      if (details && previous[i] !== undefined) details.open = previous[i];
    });
  }
  list.onchange = () => {
    report.replaceChildren();
    display();
  };
  function populate() {
    const visible = records.filter(run => !scope.value || run.course_id === Number(scope.value));
    const chosen = list.value;
    list.hidden = !visible.length;
    list.nextElementSibling.hidden = !!visible.length;
    list.innerHTML = visible.map(run => `<option value="${key(run)}">${escapeText(run.course)} · ${escapeText(run.title)} · ${run.kind} · ${runTime(run)} · ${runLabels[run.status]}</option>`).join("");
    if (visible.some(run => key(run) === chosen)) list.value = chosen;
    else report.replaceChildren();
    display();
  }
  scope.onchange = populate;
  async function read() {
    try {
      records = await api("dashboard");
      state.runs = records.length;
      if (!root.isConnected) return;
      const totals = {models:0,tools:0,checks:0,repairs:0};
      const breakdowns = records.filter(run => run.kind === "拆解").length;
      const stats = records.map(runMetrics);
      for (const stat of stats) {
        for (const field of Object.keys(totals)) {
          if (field !== "models" || !stat.legacy) totals[field] += stat[field];
        }
      }
      const legacy = stats.filter(stat => stat.legacy).length;
      const metrics = [["模型请求",legacy === stats.length && legacy ? "—" : totals.models],
        ["材料检索",totals.tools],["校验次数",totals.checks],["修正轮次",totals.repairs]];
      root.querySelector(".overview").innerHTML = `
        <div class="line"><h2>全部课程</h2><small>${state.courses.length} 门课程 · ${state.jobs.length} 份作业</small></div>
        <div class="run-total"><strong>${records.length}</strong> 次运行 <span>智能拆解 ${breakdowns} 次 · 提交前自查 ${records.length-breakdowns} 次</span></div>
        <div class="metrics">${metrics.map(([name,count]) => `<div><strong>${count}</strong><small>${name}</small></div>`).join("")}</div>
        ${legacy ? `<p class="hint">${legacy} 条早期记录缺少请求计数，模型请求合计仅统计有记录的运行。</p>` : ""}`;
      populate();
      if (records.some(r => r.status === "running")) setTimeout(read,1500);
    } catch (error) { report.textContent = error.message; }
  }
  await read();
}

function proof(label, ref) {
  if (!ref) return "";
  return `<details><summary>${label} · ${escapeText(ref.file)} · ${escapeText(ref.location)}</summary>
    <blockquote>${escapeText(ref.quote)}</blockquote></details>`;
}

function showFindings(job,run,section) {
  section.innerHTML = `<div class="line"><h2>核对结果</h2><small>${runTime(run)}</small></div>`;
  if (run.status === "running") {
    section.insertAdjacentHTML("beforeend",`<p class="hint" role="status">${escapeText(run.stage)}…</p>`);
    return;
  }
  if (run.outdated) section.insertAdjacentHTML("beforeend",'<p class="warning">作业要求已更新，本次结果对应旧材料。</p>');
  if (!run.result) {
    section.insertAdjacentHTML("beforeend",`<p class="warning">${escapeText(run.issues.join("、"))}</p>`);
    return;
  }
  const {findings,gaps} = run.result;
  section.insertAdjacentHTML("beforeend",gaps.map(gap => `<p class="warning">${escapeText(gap)}</p>`).join(""));
  const match = item => [...job.tasks,...job.cancelled].find(task =>
    task.findingKey === item.key || task.name === item.action?.trim());
  const eligible = item => item.action?.trim() && !item.ignored && !match(item);
  const pending = findings.filter(item => item.status === "missing" && eligible(item));
  const error = document.createElement("p");
  error.className = "warning";
  error.setAttribute("role","alert");
  section.append(error);
  async function change(operation, items, task, anchor) {
    const root = section.closest(".audit");
    root.inert = true;
    try {
      const indices = items.map(item => findings.indexOf(item));
      const data = await api(`assignments/${job.id}/selfchecks/${run.id}/actions`,"POST",
        {operation,indices,task_id:task?.id});
      if (operation === "add") {
        job.tasks.push(...data.added);
        run.newIds ??= new Set();
        data.added.forEach(t => run.newIds.add(t.id));
      } else if (operation === "undo") {
        job.tasks = job.tasks.filter(t => t.id !== task.id);
        run.newIds.delete(task.id);
      } else {
        items.forEach(item => item.ignored = operation === "ignore");
      }
      const top = anchor.getBoundingClientRect().top;
      const index = anchor.dataset.finding;
      showFindings(job,run,section);
      const next = index && section.querySelector(`[data-finding="${index}"]`);
      if (next) window.scrollBy(0,next.getBoundingClientRect().top - top);
    } catch (e) {
      error.textContent = e.message;
      error.scrollIntoView({block:"nearest"});
    } finally { root.inert = false; }
  }
  function control(parent,label,operation,items,task) {
    const button = document.createElement("button");
    button.className = operation === "add" ? "suggest-add" : "blue";
    button.textContent = label;
    button.onclick = () => change(operation,items,task,parent.closest("article") || parent);
    parent.append(button);
  }
  if (pending.length > 1 && !run.outdated) {
    control(section,"全部加入任务（待补充 " + pending.length + " 项）","add",pending);
  }
  for (const [key,label] of Object.entries(findingLabels)) {
    const items = findings.filter(f => f.status === key);
    if (!items.length) continue;
    section.insertAdjacentHTML("beforeend",`<h3 class="${key}">${label} · ${items.length}</h3>`);
    for (const item of items) {
      const card = document.createElement("article");
      card.dataset.finding = findings.indexOf(item);
      const action = key === "found" ? "" : item.action?.trim();
      card.innerHTML = `<b>${escapeText(item.requirement)}</b><p>${escapeText(item.comment)}</p>
        ${proof("要求",item.basis)}${proof("成果",item.proof)}`;
      if (action && !run.outdated) {
        const task = match(item);
        const bar = document.createElement("div");
        bar.className = "suggest-actions";
        if (!item.ignored || task) card.insertAdjacentHTML("beforeend",
          `<div class="suggest-copy"><strong>${key === "manual" ? "核对建议" : "修改建议"}</strong>${escapeText(action)}</div>`);
        if (task) {
          bar.innerHTML = task.cancelled ? "<small>任务已取消</small>" :
            `<span>✓ ${task.done ? "任务已完成" : "已加入任务"}</span>`;
          if (run.newIds?.has(task.id) && task.findingKey === item.key && task.name === action)
            control(bar,"撤销","undo",[item],task);
        } else if (item.ignored) {
          bar.innerHTML = "<small>本次已忽略</small>";
          control(bar,"恢复","restore",[item]);
        } else {
          control(bar,"＋ 加入任务","add",[item]);
          control(bar,"忽略","ignore",[item]);
        }
        card.append(bar);
      }
      section.append(card);
    }
  }
  section.insertAdjacentHTML("beforeend",`<div class="line suggest-footer">
    <a class="blue" href="#/job/id${job.id}">查看任务清单 ›</a>
    <button class="blue">再次自查</button></div>`);
  section.querySelector(".suggest-footer button").onclick = () => {
    const input = section.closest(".audit").querySelector("textarea");
    input.focus({preventScroll:true});
    input.closest(".panel").scrollIntoView({block:"start"});
  };
}

function checkPage(job,root) {
  root.innerHTML = `<section class="panel">
    <h2>核对作业成果</h2><p class="hint">对照本作业的原始要求和已采纳的补充通知，检查成果中是否有对应内容。图片、视频和软件运行情况需人工确认。</p>
    <label for="work-text">成果正文</label>
    <textarea id="work-text" placeholder="粘贴报告正文，或上传一份或多份成果"></textarea>
    <label for="work-files">成果文件 · DOCX / 文字型 PDF</label>
    <input id="work-files" multiple type="file" accept=".docx,.pdf">
    <div class="preview"></div><p role="alert" class="warning"></p>
    <button class="primary full inspect">读取并预览成果</button></section>
    <section class="panel findings" hidden></section>
    <section class="panel previous" hidden></section>`;
  const text = root.querySelector("textarea");
  const files = root.querySelector("input");
  const preview = root.querySelector(".preview");
  const button = root.querySelector(".inspect");
  const warning = root.querySelector(".warning");
  const section = root.querySelector(".findings");
  const history = root.querySelector(".previous");
  const path = "assignments/" + job.id + "/selfchecks";
  let token;
  function reset() {
    token = null;
    preview.replaceChildren();
    warning.textContent = "";
    button.textContent = "读取并预览成果";
  }
  text.oninput = files.onchange = reset;
  async function refresh() {
    const records = await api(path);
    if (!root.isConnected || !records.length) return;
    section.hidden = false;
    showFindings(job,records[0],section);
    button.disabled = records[0].status === "running";
    if (button.disabled) setTimeout(() => {
      if (root.isConnected) refresh().catch(fail);
    },1500);
    history.hidden = records.length < 2 || button.disabled;
    if (!history.hidden) {
      history.innerHTML = '<label for="check-list">查看历次自查</label><select id="check-list">' +
        records.map((run,i) => `<option value="${i}">${runTime(run)} · ${runLabels[run.status]}</option>`).join("") + "</select>";
      history.querySelector("select").onchange = event => {
        showFindings(job,records[event.target.value],section);
        section.scrollIntoView();
      };
    }
  }
  function fail(error) {
    warning.textContent = error.message;
    button.disabled = false;
  }
  button.onclick = async () => {
    button.disabled = true;
    text.disabled = files.disabled = true;
    warning.textContent = "";
    try {
      if (!token) {
        if (!text.value.trim() && !files.files.length) throw new Error("请粘贴成果正文或选择文件");
        const data = new FormData();
        data.append("text",text.value);
        for (const file of files.files) data.append("files",file);
        const result = await api("preview","POST",data);
        preview.innerHTML = sourceCards(result.sources);
        if (!result.token) throw new Error("没有可核对的文字，请补贴正文或重新导出文件");
        token = result.token;
        preview.insertAdjacentHTML("beforeend",'<p class="hint">确认后将作业要求及已读成果文字、文件名发送至 DeepSeek。核对结果和引文保存在本机。</p>');
        button.textContent = result.sources.some(s => s.gaps.length) ? "仅自查已读取部分" : "开始自查";
        button.disabled = false;
      } else {
        await api(path,"POST",{token});
        state.runs++;
        reset();
        await refresh();
        if (root.isConnected) section.scrollIntoView();
      }
    } catch (error) { fail(error); }
    finally { text.disabled = files.disabled = false; }
  };
  refresh().catch(fail);
}

