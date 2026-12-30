const main = document.querySelector("main");
const modal = document.querySelector("#modal");
const storageKey = "kexu.pages.v2";
const icons = {
  settings:"M4 6h3m4 0h9M4 12h9m4 0h3M4 18h3m4 0h9M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  mark: "M4 11l6 6L21 5M5 17l5 5L21 11",
  home: "M3 10L12 3l9 7v10H15v-7H9v7H3Z",
  list: "M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1",
  plus: "M12 4v16M4 12h16",
  next: "M9 6l6 6-6 6",
  prev: "M15 6l-6 6 6 6",
  phone: "M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2ZM10 18h4M10 5h4",
  chart: "M4 20V10h3v10ZM11 20V4h3v16ZM18 20V8h3v12Z",
  stars: "M10 3Q11 11 19 12Q11 13 10 21Q9 13 1 12Q9 11 10 3ZM19 2v6M16 5h6M20 17v4M18 19h4",
  code: "M7 6l-6 6 6 6M17 6l6 6-6 6M14 3l-4 18",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14"
};
function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
}
const themes = [
  ["phone","#5ad3ff","#0071f6"], ["chart","#6ce8bd","#00ad86"],
  ["stars","#bd9aff","#7044ee"], ["code","#ffba59","#ff691b"],
  ["book","#ff97b7","#ef3971"]
];
function escapeText(value) {
  return value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
}
function dateKey(date = new Date()) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}
function assignment(course, title, offset, items, completed, source = "") {
  return {
    course, title, due:offset === null ? null : dateKey() + offset, source,
    tasks:items.map(([name,requires,detail],index) => ({name,requires,detail,done:index < completed}))
  };
}
const sampleBrief = "作业通知：提交应用原型，至少展示两个关键页面，并准备一次课堂演示。";
const sampleGuide = "报告模板：写明设计目标和测试结果。界面配色说明为选做。";
function sampleReport(course) {
  return assignment(course,"应用原型展示",null,[
    ["绘制两个关键页面",null,"作业通知要求至少展示两个关键页面。"],
    ["准备课堂演示",0,"根据作业通知准备演示。建议选择一条用户操作路径。"],
    ["整理设计报告",0,"报告模板要求记录设计目标与测试结果。"]
  ],0,sampleBrief+" "+sampleGuide);
}
function initialState() {
  const app = sampleReport(0);
  app.due = dateKey()+2;
  app.source += "。截止时间为演示设置。";
  return {
    courses:["原型设计","数据分析","创新实践","软件工程","研究方法"],
    jobs:[
      app,
      assignment(1,"数据分析练习",3,[["整理数据"],["训练模型"],["分析实验结果",1],["撰写实验报告",2]],2),
      assignment(2,"期末项目",5,[["确定选题"],["设计工具交互原型",0],["开发小工具",1],["准备答辩",2]],1),
      assignment(3,"课程设计",7,[["确定系统架构"],["实现服务接口"],["测试服务调用"],["整理工程文件",2]],2),
      assignment(4,"文献综述",9,[["查找文献"],["撰写综述"],["核对参考文献"]],3)
    ]
  };
}
let state;
function save() {
  try {
    localStorage.setItem(storageKey,JSON.stringify(state));
  } catch {
    document.querySelector("#message").textContent = "浏览器存储不可用，进度仅在当前页面保留";
  }
}
function progress(tasks) {
  const units = tasks.flatMap(task => task.steps?.length ? task.steps : [task]);
  const done = units.filter(task => task.done).length;
  return {done, total:units.length, percent:Math.round(done * 100 / units.length) || 0};
}
function deadline(job) {
  if (job.due === null) return "截止时间待确认";
  const days = job.due - dateKey();
  if (days < 0) return `已逾期 ${-days} 天`;
  return days === 0 ? "今天截止" : `剩余 ${days} 天`;
}
function dock(page) {
  return `<nav class="dock">
    <a href="#/" class="${page === "home" ? "active" : ""}">${icon("home")}主屏幕</a>
    <a class="primary" href="#/new">${icon("plus")}新建作业</a>
    <a href="#/all" class="${page === "all" ? "active" : ""}">${icon("list")}全部作业</a>
  </nav>`;
}
function check(j,t,index) {
  const parent = state.jobs[j].tasks[t];
  const task = index === undefined ? parent : parent.steps[index];
  const partial = !task.done && task.steps?.some(step => step.done);
  return `<button class="tick ${task.done ? "checked" : partial ? "partial" : ""}"
    data-job="${j}" data-task="${t}" ${index === undefined ? "" : `data-step="${index}"`}
    aria-label="完成 ${escapeText(task.name)}" aria-pressed="${partial ? "mixed" : task.done}"></button>`;
}
function courseKey(index) {
  return connected ? "id" + state.courseIds[index] : index;
}
function jobKey(index) {
  return connected ? "id" + state.jobs[index].id : index;
}
function courseTile(name,index) {
  const [symbol,top,base] = themes[index % themes.length];
  const jobs = state.jobs.filter(job => job.course === index);
  const done = jobs.length && jobs.every(job => job.tasks.length && job.tasks.every(task => task.done));
  return `<a class="course" href="#/course/${courseKey(index)}"><span class="tile" style="--top:${top};--base:${base}">${icon(symbol)}${done ? '<span class="badge">✓</span>' : ""}</span>${escapeText(name)}</a>`;
}
function home() {
  const p = progress(state.jobs.flatMap(job => job.tasks));
  const {result,more} = recommendations();
  const rows = result.map(({j,t,course,unlocks,minutes,step}) => {
    const job = state.jobs[j];
    const task = job.tasks[t];
    const title = step >= 0 ? task.steps[step].name : task.name;
    const reason = unlocks ? ` · 解锁 ${unlocks} 项后续任务` : "";
    return `<div class="row">${check(j,t,step < 0 ? undefined : step)}
      <a class="copy" href="#/job/${jobKey(j)}/${connected ? "id" + task.id : t}"><b>${taskText(title)}</b>
      <small><i class="dot" style="background:${themes[course % themes.length][2]}"></i>${escapeText(state.courses[course])} · 约 ${minutes} 分钟 · ${deadline(job)}${reason}</small></a>
      <span class="arrow">${icon("next")}</span></div>`;
  }).join("");
  const top = `<header><div class="brand"><i>${icon("mark")}</i><h1>课序</h1></div>
    <div class="line home-actions"><time class="clock"></time>
      ${connected ? `<a class="dashboard-link" href="#/dashboard">${icon("chart")}智能体仪表盘 <small>${state.runs} 次运行</small></a><a href="#/settings" class="settings-link" aria-label="设置" title="设置">${icon("settings")}</a>` : '<a class="dashboard-link" target="_blank" rel="noopener noreferrer" href="https://github.com/dongzhuiz/kexu">GitHub 源码 ↗</a>'}
    </div></header>`;
  if (connected && !state.courses.length) return top + welcome();
  return top + (connected ? "" : `<section class="panel demo-intro line">
    <div><h2>把作业要求变成行动清单</h2>
    <p class="hint">交互演示使用模拟材料，进度仅存在当前浏览器。完整 AI 分析需本地运行。</p></div>
    <a class="primary" href="#/sample">体验任务拆解 ›</a></section>`) + `<section class="widgets">
      <div class="panel recommendations"><div class="line"><h2>今日推荐</h2>
        ${more ? '<button class="blue" id="another">换一批 ↻</button>' : ""}</div>
        ${budgetBar()}
        ${rows || `<p class="hint">${!p.total ? "添加任务后即可查看推荐" : p.total === p.done ? "所有任务已完成" : "暂无适合的任务，试试更长的时间或检查前置任务"}</p>`}</div>
      <section class="panel home-calendar" aria-label="截止日历">${calendar(homeDay,true)}</section>
      <div class="stats"><h2>任务进度</h2>
        <div class="ring"><svg viewBox="0 0 120 120" fill="none" stroke-width="10">
          <circle cx="60" cy="60" r="53" stroke="#ffffff45"/>
          <circle cx="60" cy="60" r="53" pathLength="100" stroke="white" stroke-linecap="round" stroke-dasharray="${p.percent} 100"/>
        </svg><strong>${p.percent}%</strong></div>
        <div class="line"><span><b>${p.done}</b>已完成</span><span><b>${p.total-p.done}</b>待完成</span></div>
      </div>
    <section class="courses"><div class="line section"><h2>我的课程</h2><small>${state.courses.length} 门课程</small></div>
    <section class="grid">${state.courses.map(courseTile).join("")}
      <button class="course" id="add"><span class="tile add">${icon("plus")}</span>添加课程</button>
    </section></section></section>${dock("home")}`;
}
function header(title,right="") {
  return `<header class="page-nav"><a class="back" href="#/">${icon("home")}返回主屏幕</a><h2>${escapeText(title)}</h2><small>${right}</small></header>`;
}
function listing(course) {
  const all = course === undefined;
  const jobs = state.jobs.map((job,j) => {
    if (!all && job.course !== course) return "";
    const p = progress(job.tasks);
    return `<a class="row" href="#/job/${jobKey(j)}"><div class="copy"><b>${escapeText(job.title)}</b>
      <small>${escapeText(state.courses[job.course])} · ${!p.total ? "已保存材料" : p.done === p.total ? "已完成" : deadline(job)}</small></div>
      <span class="blue">${p.done}/${p.total}</span>${icon("next")}</a>`;
  }).join("");
  const edit = connected && !all ? '<button class="blue manage-course">编辑课程</button>' : "";
  return header(all ? "全部作业" : state.courses[course], edit) + `<div class="panel">${jobs || (all ? "还没有作业" : "这门课还没有作业")}</div>
    ${all ? dock("all") : `<a class="primary full" href="#/new/${courseKey(course)}">新建作业 ›</a>`}`;
}
function taskText(value) {
  return escapeText(value.replace(/[（(][^()（）\n]*?\d+(?:\.\d+)?\s*分(?:[、，,／/][^()（）\n]*?\d+(?:\.\d+)?\s*分)*[）)]/g,
    group => /通过|合格|最低|达到|至少|不少于|分钟|学分/.test(group) ? group : "").trim() || value);
}
function detail(j,focus) {
  const job = state.jobs[j];
  const p = progress(job.tasks);
  const split = job.tasks.findIndex(task => task.findingKey);
  function groupTitle(index) {
    if (split < 0 || (index !== 0 && index !== split)) return "";
    const extra = index === split;
    const group = progress(extra ? job.tasks.slice(split) : job.tasks.slice(0,split));
    return `<h3 class="task-group">${extra ? "自查补充" : "原有任务"} <small>${group.done}/${group.total}</small></h3>
      ${extra ? `<div class="line recheck"><small>可直接勾选完成，也可以再核对一次成果。</small><a class="blue" href="#/selfcheck/id${job.id}">再次自查 ›</a></div>` : ""}`;
  }
  const rows = job.tasks.map((task,t) => `${groupTitle(t)}<div class="row saved-task ${t===focus ? "focus" : ""}">
    ${connected && job.tasks.length > 1 ? `<button class="grip" data-index="${t}" aria-label="拖动排序或用上下键移动第 ${t+1} 项" title="拖动排序或使用上下键">☰</button>` : ""}${check(j,t)}
    <div class="copy"><b>${task.original ? taskText(task.name) : escapeText(task.name)}</b>
    <small>预计 ${estimate(task)} 分钟${task.steps?.some(step => step.review && !step.done) ? " · 需复查" : ""}</small>
    ${task.steps?.length ? `<details class="step-list" ${task.collapsed && t !== focus ? "" : "open"}>
      <summary>执行步骤 · ${task.steps.filter(step => step.done).length}/${task.steps.length}</summary>
      ${task.steps.map((step,i) => `<div class="saved-step">${check(j,t,i)}<span>${task.original ? taskText(step.name) : escapeText(step.name)}</span></div>`).join("")}
    </details>` : ""}
    ${waitingFor(job,task).map(previous => `<small>建议先完成「${escapeText(previous.name)}」</small>`).join("")}
    ${task.detail ? `<details ${focus === t ? "open" : ""}><summary class="blue">查看依据与建议</summary><p class="desc">${escapeText(task.detail)}</p></details>` : ""}
    </div>${connected ? `<button class="blue edit-task" data-index="${t}">编辑</button>` : ""}</div>`).join("");
  const controls = connected ? `<div class="line job-meta"><a class="blue" href="#/course/${courseKey(job.course)}">${icon("prev")}${escapeText(state.courses[job.course])}</a>
      <small>${job.due === null ? "" : new Date(job.due * 86400000).toISOString().slice(0,10) + " · "}${deadline(job)}</small></div>
    <div class="line notice-links"><button class="blue" id="add-notice">＋ 补充通知</button><button class="blue" id="history">更新记录</button></div>
    <div class="audit-links">
      <a href="#/selfcheck/id${job.id}">${icon("list")}提交前自查${icon("next")}</a>
    </div>
    <nav class="granularity tabs" aria-label="作业详情">
      <button aria-pressed="true" data-view="tasks">任务清单</button>
      <button aria-pressed="false" data-view="notes">注意事项</button>
      <button aria-pressed="false" data-view="materials">原始材料</button>
    </nav>` : "";
  return header(job.title,connected ? '<button class="blue manage-job">编辑作业</button>' : `${p.done}/${p.total}`) + controls +
    `<section class="panel" id="tasks">
      <div class="line"><h2>任务清单 <small>${p.done}/${p.total}</small></h2>${connected ? '<button class="blue add-task">＋ 新增任务</button>' : deadline(job)}</div>
      ${p.total ? `<progress value="${p.done}" max="${p.total}"></progress>
      ${connected ? `<div class="line task-tools"><button class="blue fold">收起步骤</button><button class="blue jump">智能拆解 ↓</button></div>` : ""}${rows}` : '<p class="hint">材料已保存，暂无任务。</p>'}
      ${job.cancelled?.length ? `<details><summary>已取消 · ${job.cancelled.length}</summary>${job.cancelled.map(t => `<p>${escapeText(t.name)} · ${t.done ? "此前已完成" : "已移出待办"}</p>`).join("")}</details>` : ""}</section>
    ${connected ? `<section class="panel" id="analysis">
      <h2>智能拆解</h2>
      <p class="hint">分析时将向 DeepSeek 发送已填截止日期、材料名称和已读取文字。勾选后可保存为任务。</p>
      <button class="primary full analyze" disabled>开始智能拆解</button>
      <p class="warning" role="alert"></p><div class="output"></div>
      </section><section hidden class="panel" id="notes">完成智能拆解后，可在这里查看待确认的问题。</section>
      <section hidden class="panel" id="materials">正在读取材料…</section>` :
      `<details class="panel"><summary>查看材料</summary>${escapeText(job.source || "本地演示数据")}</details>`}
    <a class="primary full" href="#/">返回主屏幕 ›</a>`;
}
function courseOptions(selected) {
  return state.courses.map((name,i) =>
    `<option value="${i}" style="--course-color:${themes[i % themes.length][2]}" ${selected===i ? "selected" : ""}>${escapeText(name)}</option>`).join("");
}
function createPage(course) {
  return header("新建作业") + `<form id="create" class="panel">
    <div class="line course-heading">
      <label for="course">所属课程</label>
      <button type="button" id="add-course" class="blue" aria-haspopup="dialog">${icon("plus")}新建课程</button>
    </div>
    <select id="course" required>${courseOptions(course) || '<option value="">请先新建课程</option>'}</select>
    <label for="title">作业名称</label><input id="title" required maxlength="80" placeholder="例如，期末项目">
    <label for="due">截止日期（选填）</label><input type="date" id="due">
    ${connected ? uploadForm() + '</form>' : `<label for="text">作业要求</label><textarea id="text" required placeholder="在这里粘贴文字，每行或每句生成一项任务"></textarea>
    <p class="desc">演示版按句分条，内容保存在当前浏览器。请勿输入个人信息。</p>
    <button class="primary full">生成任务清单 ›</button>
    </form>
    <section class="panel"><h2>体验多文件拆解</h2>
    <p class="hint">查看通知与模板，选择需要保存的预设任务。</p>
    <button class="blue full" id="demo">运行双文件演示 ›</button></section>`}`;
}
function addJob(job) {
  const id = state.jobs.push(job)-1;
  save();
  location.hash = `/job/${id}`;
}
function runSample() {
  const job = sampleReport(0);
  job.tasks.push({name:"补充界面配色说明",detail:"报告模板标明此项选做。",done:false});
  main.innerHTML = header("任务拆解示例") + `
    <section class="panel"><h2>两份模拟材料</h2><p class="hint">${sampleBrief}</p><p class="hint">${sampleGuide}</p></section>
    <section class="panel"><h2>选择要保存的任务</h2>
    <p class="hint">以下为预设拆解结果，未调用模型。可调整选择，保存后试试勾选进度。</p>
    ${job.tasks.map((task,i)=>`<label class="row sample-option"><input type="checkbox" ${i===3 ? "" : "checked"}>
    <span class="copy"><b>${task.name}${i===3 ? "（选做）" : ""}</b><small>${task.detail}</small></span></label>`).join("")}
    <button class="primary full" id="sample-save"></button></section>`;
  const checks = [...main.querySelectorAll(".sample-option input")];
  const submit = main.querySelector("#sample-save");
  function update() {
    const count = checks.filter(box => box.checked).length;
    submit.disabled = !count;
    submit.textContent = count ? "保存为任务（" + count + "）" : "请先选择任务";
  }
  checks.forEach(box => box.onchange = update);
  update();
  submit.onclick = () => {
    job.tasks = job.tasks.filter((_,i) => checks[i].checked);
    if (!checks[0].checked) job.tasks.forEach(t => delete t.requires);
    job.title += "（示例）";
    job.due = dateKey()+3;
    addJob(job);
  };
}
function newCourse() {
  modal.innerHTML = `<form><h2>添加课程</h2><label for="name">课程名称</label>
    <input id="name" required maxlength="32" autofocus><p class="hint"></p>
    <div class="line"><button type="button" class="blue">取消</button><button class="primary">添加</button></div></form>`;
  modal.showModal();
  modal.querySelector("button").onclick = () => modal.close();
  modal.querySelector("form").onsubmit = async event => {
    event.preventDefault();
    const name = modal.querySelector("input").value.trim();
    if (!name || state.courses.includes(name)) {
      modal.querySelector("p").textContent = name ? "该课程已存在" : "请输入课程名称";
      return;
    }
    if (connected) {
      const button = modal.querySelector(".primary");
      button.disabled = true;
      try {
        const created = await api("courses","POST",{name});
        state.courseIds.push(created.id);
      } catch (error) {
        modal.querySelector("p").textContent = error.message;
        return;
      } finally {
        button.disabled = false;
      }
    }
    const index = state.courses.push(name) - 1;
    if (!connected) save();
    modal.close();
    const selector = document.querySelector("#course");
    if (selector) {
      selector.innerHTML = courseOptions(index);
      selector.focus();
    } else {
      render();
    }
  };
}
function clock() {
  const time = document.querySelector("time");
  if (time) time.textContent = new Date().toLocaleString("zh-CN",{
    month:"long",day:"numeric",weekday:"short",hour:"2-digit",minute:"2-digit",hour12:false
  });
}
function render() {
  const [,page,value,focus] = location.hash.split("/");
  let index = Number(value);
  if (connected && value?.startsWith("id")) {
    const id = Number(value.slice(2));
    index = ["job","dashboard","selfcheck"].includes(page) ? state.jobs.findIndex(job => job.id === id) : state.courseIds.indexOf(id);
  }
  document.body.className = "";
  if (!connected && page === "sample") runSample();
  else if (page === "calendar") main.innerHTML = calendar(value);
  else if (connected && page === "settings") settingsPage();
  else if (connected && page === "dashboard") {
    dashboardPage();
  }
  else if (connected && state.jobs[index] && page === "selfcheck") {
    auditPage(state.jobs[index]);
  }
  else if (page === "course" && state.courses[index]) {
    main.innerHTML = listing(index);
    if (connected) main.querySelector(".manage-course").onclick = () => manageItem(index);
  }
  else if (page === "all") main.innerHTML = listing();
  else if (page === "job" && state.jobs[index]) {
    const taskIndex = focus?.startsWith("id") ?
      state.jobs[index].tasks.findIndex(task => task.id === Number(focus.slice(2))) : Number(focus);
    main.innerHTML = detail(index,taskIndex);
    if (connected) {
      const job = state.jobs[index];
      setupManagement(job);
      setupNotices(job);
      showMaterials(job);
      main.querySelectorAll(".edit-task").forEach(button => {
        button.onclick = () => {
          const task = job.tasks[button.dataset.index];
          const suggestion = job.suggestions?.find(item => item.title.trim() === (task.original || task.name));
          editContent(task.name,task.steps.map(step => step.name),suggestion?.steps || [],async edit => {
            const updated = await api(`assignments/${job.id}/tasks/${task.id}`,"PUT", edit);
            Object.assign(task, updated);
            render();
          }, () => removeTask(job, task),task.minutes);
        };
      });
    }
  }
  else if (page === "new") {
    main.innerHTML = createPage(index);
    document.querySelector("#add-course").onclick = newCourse;
    if (connected) {
      setupUpload(document.querySelector("#create"));
      if (!state.courses.length) newCourse();
      return;
    }
    document.querySelector("#demo").onclick = () => location.hash = "#/sample";
    document.querySelector("#create").onsubmit = event => {
      event.preventDefault();
      const text = document.querySelector("#text").value.trim();
      const items = text.split(/[。；;\n]+/).map(line => line.trim()).filter(Boolean).map(line => [line]);
      const title = document.querySelector("#title").value.trim();
      if (!title || !items.length) {
        document.querySelector("#create .desc").textContent = "请填写作业名称和至少一条有效要求";
        return;
      }
      const job = assignment(Number(document.querySelector("#course").value),title,null,items,0,text);
      const date = document.querySelector("#due").valueAsNumber;
      if (Number.isFinite(date)) job.due = date / 86400000;
      addJob(job);
    };
  } else {
    document.body.className = "home";
    main.innerHTML = home();
    if (main.querySelector(".welcome")) { clock(); bindSample(); return; }
    setupBudget();
    setupCalendar();
    document.querySelector("#add").onclick = newCourse;
    clock();
  }
}
main.addEventListener("click",async event => {
  const button = event.target.closest(".tick");
  if (!button) return;
  const job = state.jobs[button.dataset.job];
  const task = job.tasks[button.dataset.task];
  if (connected) {
    button.disabled = true;
    try {
      const step = button.dataset.step;
      const change = step === undefined ? {done:!task.done} :
        {step:Number(step),step_name:task.steps[step].name,done:!task.steps[step].done};
      const result = await api(`assignments/${job.id}/tasks/${task.id}`,"PATCH",change);
      Object.assign(task,result);
    } catch (error) {
      button.disabled = false;
      document.querySelector("#message").textContent = error.message;
      return;
    }
    if (!button.isConnected) return;
  } else {
    task.done = !task.done;
    save();
  }
  render();
});
window.addEventListener("hashchange",() => {
  modal.close();
  render();
  window.scrollTo(0,0);
});
async function start() {
  if (connected) {
    try {
      await loadWorkspace();
    } catch (error) {
      main.textContent = error.message + "，请刷新重试";
      return;
    }
  } else {
    try {
      state = JSON.parse(localStorage.getItem(storageKey));
    } catch {}
    state ??= initialState();
    save();
  }
  setInterval(clock,10000);
  render();
}
start();

