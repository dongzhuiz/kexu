let budget = 0;
let batch = 0;
const dayMs = 86400000;
function formatDay(day) {
  return day == null ? "未设置" : new Date(day * dayMs).toISOString().slice(0,10);
}
function roughMinutes(name) {
  if (/封面|命名|上传|填写|确认/.test(name)) return 10;
  if (/检查|整理|打包|提交/.test(name)) return 15;
  return /开发|撰写|实验|编程/.test(name) ? 60 : 30;
}
function estimate(task) {
  if (task.minutes || task.suggestedMinutes) return task.minutes || task.suggestedMinutes;
  if (task.steps?.length) return task.steps.reduce((sum,step) => sum + roughMinutes(step.name),0);
  return roughMinutes(task.name);
}
function unitMinutes(task, step) {
  if (step && !task.minutes && !task.suggestedMinutes) return roughMinutes(step.name);
  return Math.ceil(estimate(task) / (task.steps?.length || 1));
}
function waitingFor(job, task) {
  return job.tasks.filter((other,i) => !other.done &&
    (task.requires === i || task.dependencies?.includes(other.id)));
}
function recommendations() {
  const candidates = [];
  state.jobs.forEach((job,j) => {
    const pending = job.tasks.filter(task => !task.done);
    const remaining = pending.reduce((sum,task) => {
      if (!task.steps?.length) return sum + estimate(task);
      return sum + task.steps.reduce((total,s) => total + (s.done ? 0 : unitMinutes(task,s)),0);
    },0);
    const percent = progress(job.tasks).percent;
    const blockers = new Map(pending.map(task => [task,waitingFor(job,task)]));
    const unlocks = new Map();
    for (const waiting of blockers.values()) {
      if (waiting.length === 1) unlocks.set(waiting[0],(unlocks.get(waiting[0]) || 0) + 1);
    }
    const days = job.due == null ? Infinity : job.due - dateKey();
    const slack = days - remaining / 120;
    job.tasks.forEach((task,t) => {
      if (task.done || blockers.get(task).length) return;
      const step = task.steps?.findIndex(s => !s.done) ?? -1;
      const minutes = unitMinutes(task,task.steps?.[step]);
      if (budget && minutes > budget) return;
      candidates.push({j,t,course:job.course,step,minutes,days,slack,unlocks:unlocks.get(task) || 0,percent});
    });
  });
  candidates.sort((a,b) => Number(b.days <= 0) - Number(a.days <= 0) ||
    a.slack-b.slack || b.unlocks-a.unlocks || b.percent-a.percent);
  const first = candidates.filter((item,i) => candidates.findIndex(other => other.course === item.course) === i);
  const sorted = [...first,...candidates.filter(item => !first.includes(item))];
  const offset = batch % (sorted.length || 1);
  let left = budget || Infinity;
  const result = [];
  for (const item of [...sorted.slice(offset),...sorted.slice(0,offset)]) {
    if (item.minutes > left) continue;
    result.push(item);
    left -= item.minutes;
    if (result.length === 3) break;
  }
  return {result,more:sorted.length > result.length};
}
function budgetBar() {
  const presets = [0,15,30,60];
  return `<div class="time-options">${presets.map(n =>
    `<button data-minutes="${n}" aria-pressed="${n === budget}">${n === 0 ? "不限" : n === 60 ? "1 小时" : n + " 分"}</button>`).join("")}
    <button id="custom-time" aria-pressed="${!presets.includes(budget)}">${presets.includes(budget) ? "自定义" : budget + " 分"}</button></div>`;
}
function setupBudget() {
  function set(value) {
    budget = value;
    batch = 0;
    render();
  }
  main.querySelectorAll("[data-minutes]").forEach(button => {
    button.onclick = () => set(Number(button.dataset.minutes));
  });
  main.querySelector("#custom-time").onclick = () => {
    modal.innerHTML = `<form><h2>可用时间</h2><label for="available">分钟</label>
      <input id="available" type="number" min="1" max="1440" required value="${budget || 45}" autofocus>
      <div class="line"><button type="button" class="blue">取消</button><button class="primary">确定</button></div></form>`;
    modal.querySelector("button").onclick = () => modal.close();
    modal.querySelector("form").onsubmit = event => {
      event.preventDefault();
      const amount = modal.querySelector("input").valueAsNumber;
      modal.close();
      set(amount);
    };
    modal.showModal();
  };
  const more = main.querySelector("#another");
  if (more) more.onclick = () => { batch++; render(); };
}

let homeDay = null;
function calendar(value, compact = false) {
  const today = dateKey();
  const upcoming = [...new Set(state.jobs.map(j => j.due).filter(d => d !== null && d >= today))].sort((a,b) => a-b);
  const initial = compact ? upcoming[0] ?? today : today;
  const selected = value && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) ?
    Date.parse(value)/dayMs : initial;
  const month = new Date(selected*dayMs);
  month.setUTCDate(1);
  function monthLink(offset) {
    const target = new Date(month);
    target.setUTCMonth(target.getUTCMonth()+offset);
    return "#/calendar/" + formatDay(target.getTime()/dayMs);
  }
  const start = month.getTime()/dayMs - (month.getUTCDay()+6)%7;
  const next = new Date(month);
  next.setUTCMonth(next.getUTCMonth()+1);
  const count = Math.ceil((next.getTime()/dayMs - start)/7)*7;
  const cells = Array.from({length:count},(_,index) => {
    const day = start + index;
    const date = new Date(day*dayMs);
    const jobs = state.jobs.filter(job => job.due === day);
    const dots = jobs.slice(0,4).map(job =>
      `<i class="dot" style="background:${themes[job.course % themes.length][2]}"></i>`).join("");
    return `<a href="#/calendar/${formatDay(day)}" aria-label="${formatDay(day)}，${jobs.length} 份作业"
      class="${date.getUTCMonth() !== month.getUTCMonth() ? "outside" : ""} ${day === today ? "today" : ""} ${day === selected ? "selected" : ""}">
      ${date.getUTCDate()}<span>${dots}</span></a>`;
  }).join("");
  function entries(filter) {
    return state.jobs.map((job,j) => {
      if (!filter(job)) return "";
      const p = progress(job.tasks);
      return `<a class="row" href="#/job/${jobKey(j)}"><i class="dot" style="background:${themes[job.course % themes.length][2]}"></i>
        <div class="copy"><b>${escapeText(job.title)}</b><small>${escapeText(state.courses[job.course])}</small></div>
        <small>${p.total ? p.done + "/" + p.total : "暂无任务"}</small></a>`;
    }).join("");
  }
  const grid = `<div class="month">${[..."一二三四五六日"].map(day => "<small>"+day+"</small>").join("")}${cells}</div>`;
  const monthName = `${month.getUTCFullYear()} 年 ${month.getUTCMonth()+1} 月`;
  if (compact) {
    const date = new Date(selected * dayMs);
    const jobs = state.jobs.filter(job => job.due === selected);
    const label = date.getUTCMonth()+1 + " 月 " + date.getUTCDate() + " 日";
    const summary = jobs.length ? `${jobs.length} 份作业截止` : "没有作业截止";
    return `<div class="line month-head">
      <h2>${monthName}</h2>
      <div><a aria-label="上个月" href="${monthLink(-1)}">${icon("prev")}</a>
        <a href="#/calendar/${formatDay(today)}">今天</a>
        <a aria-label="下个月" href="${monthLink(1)}">${icon("next")}</a></div>
      </div>${grid}
      <a class="day-summary" aria-live="polite" href="#/calendar/${formatDay(selected)}">
        <b>${label}</b><span>${summary}</span>${icon("next")}
      </a>`;
  }
  const undated = entries(job => job.due === null);
  return header("截止日历",'<a class="blue" href="#/calendar">今天</a>') +
    `<section class="panel"><div class="line"><a class="blue" aria-label="上个月" href="${monthLink(-1)}">${icon("prev")}</a>
    <h2>${monthName}</h2>
    <a class="blue" aria-label="下个月" href="${monthLink(1)}">${icon("next")}</a></div>
    ${grid}
    ${upcoming.length ? `<a class="blue" href="#/calendar/${formatDay(upcoming[0])}">最近截止 · ${formatDay(upcoming[0])} ›</a>` : ""}</section>
    <section class="panel"><h2>${formatDay(selected)} 截止</h2>${entries(job => job.due === selected) || '<p class="hint">这一天没有作业截止</p>'}</section>
    ${undated ? '<section class="panel"><h2>日期待确认</h2>'+undated+'</section>' : ""}`;
}

function setupCalendar() {
  const panel = main.querySelector(".home-calendar");
  panel.onclick = event => {
    const link = event.target.closest("a");
    if (!link || link.matches(".day-summary") || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    homeDay = link.hash.split("/").pop();
    const control = link.closest(".month-head") ? link.getAttribute("aria-label") : null;
    panel.innerHTML = calendar(homeDay,true);
    const target = control ? panel.querySelector(`[aria-label="${control}"]`) : panel.querySelector(".selected");
    target.focus({preventScroll:true});
  };
}
