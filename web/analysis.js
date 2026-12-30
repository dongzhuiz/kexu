function editContent(name, steps, suggested, commit, remove, minutes) {
  modal.innerHTML = `<form>
    <h2>${name ? "编辑任务" : "新增任务"}</h2>
    <label for="edit-name">任务名称</label>
    <input id="edit-name" required autofocus>
    ${!name || remove ? '<label for="minutes">整项预计用时（分钟）</label><input type="number" id="minutes" min="1" max="10080" placeholder="留空自动估算">' : ""}
    <div class="line"><label for="edit-steps">执行步骤</label>
      <button class="blue" type="button" id="use-steps">填入建议步骤</button></div>
    <textarea id="edit-steps" placeholder="每行一步，留空时按整项完成"></textarea>
    <small>可增删或调整顺序。改写后的步骤需重新勾选。</small>
    ${remove ? '<button type="button" class="remove">删除任务</button>' : ""}
    <p class="warning" role="alert"></p>
    <div class="line"><button type="button" class="blue cancel">取消</button>
      <button class="primary">${name ? "保存修改" : "添加任务"}</button></div></form>`;
  if (remove) modal.querySelector(".remove").onclick = remove;
  const title = modal.querySelector("#edit-name");
  const duration = modal.querySelector("#minutes");
  if (duration && minutes) duration.value = minutes;
  const lines = modal.querySelector("#edit-steps");
  title.value = name;
  lines.value = steps.join("\n");
  const fill = modal.querySelector("#use-steps");
  fill.hidden = !suggested.length;
  fill.onclick = () => {
    lines.value = [...new Set([...lines.value.split("\n"), ...suggested].filter(Boolean))].join("\n");
  };
  modal.querySelector(".cancel").onclick = () => modal.close();
  modal.querySelector("form").onsubmit = async event => {
    event.preventDefault();
    const updated = lines.value.split("\n").map(s => s.trim()).filter(Boolean);
    const submit = event.submitter;
    submit.disabled = true;
    try {
      if (!title.value.trim() || new Set(updated).size !== updated.length) {
        throw new Error("请填写任务名称，并检查是否有重复步骤");
      }
      const edit = {name:title.value.trim(),steps:updated};
      if (duration) edit.minutes = duration.value ? duration.valueAsNumber : null;
      await commit(edit);
      modal.close();
    } catch (error) {
      modal.querySelector(".warning").textContent = error.message;
      submit.disabled = false;
    }
  };
  modal.showModal();
}

function renderPlan(plan, sources, saved, review, notes) {
  if (!plan) return "";
  const blocks = new Map();
  for (const source of sources) {
    for (const block of source.blocks) blocks.set(block.block_id, source.name + " · " + block.location);
  }
  const names = new Map(plan.tasks.map(task => [task.id,task.title]));
  const facts = new Map(plan.facts.map(fact => [fact.id,fact]));
  function evidence(fact) {
    if (!fact) return "";
    return `<p>${escapeText(fact.statement)}</p>` + fact.evidence.map(ref =>
      `<small>${escapeText(blocks.get(ref.block_id) || "来源待核对")}</small>
       <blockquote>${escapeText(ref.quote)}</blockquote>`).join("");
  }
  const items = plan.tasks.map((task, index) => {
    const previous = task.depends_on.map(key => names.get(key)).filter(Boolean);
    const exists = saved.get(task.title.trim());
    return `<div class="choice-group"><div class="task-choice">
      <input type="checkbox" value="${index}" aria-label="选择任务 ${index + 1}"
        ${exists ? "checked disabled" : review ? "" : "checked"}>
      <details class="suggestion">
      <summary>${escapeText(exists?.name || task.title)}${exists?.cancelled ? " · 已取消" : exists ? " · 已保存" : ""}</summary>
      <small>${escapeText(task.priority_reason)}</small>
      ${previous.length ? "<p>建议先完成「" + escapeText(previous.join("、")) + "」</p>" : ""}
      <div class="original-steps"><h4>建议步骤</h4>
      <ol>${task.steps.map(step => "<li>" + taskText(step) + "</li>").join("")}</ol></div>
      <h4>自查标准</h4><p>${escapeText(task.done_when)}</p>
      <h4>材料依据</h4>${task.fact_ids.map(key => evidence(facts.get(key))).join("")}
    </details>
    ${exists ? "" : '<button class="blue edit-choice">编辑</button>'}</div>
    <div class="step-choices"></div></div>`;
  }).join("");
  notes.innerHTML = plan.deadlines.map(date =>
    `<p class="hint">${escapeText(date.scope)} · ${escapeText(date.raw || "时间待确认")}</p>`).join("") +
    (plan.questions.length ? "<h2>待向老师确认</h2>" : "<p>暂无待确认问题</p>") +
    plan.questions.map(q => `<details><summary>${escapeText(q.question)}</summary>
      <p>${escapeText(q.reason)}</p>${q.fact_ids.map(id => evidence(facts.get(id))).join("")}</details>`).join("");
  return '<div class="granularity"></div>' + items + '<div class="save-actions"></div>';
}

function workProgress(run) {
  const events = run.events;
  const latest = events.at(-1);
  const finished = run.status === "ready";
  const running = run.status === "running";
  const checks = ["verify_evidence","check_coverage","check_conflicts","check_dependencies"];
  const lastDraft = events.findLastIndex(event => /生成初稿|定向修正/.test(event.summary));
  const checking = events.slice(lastDraft + 1).some(event => checks.some(key => event.summary.startsWith(key)));
  const stage = finished ? 3 : checking || run.status === "review" ? 2 : lastDraft >= 0 ? 1 : 0;
  const names = ["读取材料","整理任务","核对要求","生成清单"];
  const stages = names.map((name,i) => {
    const done = i < stage || finished;
    const active = i === stage && running;
    return `<span class="${done ? "passed" : active ? "current" : ""}"><i>${done ? "✓" : ""}</i>${name}</span>`;
  }).join("");
  const status = {ready:"拆解完成",review:"请核对结果",failed:"分析中断"};
  const current = latest?.summary || "正在读取材料";
  const label = checking ? "正在核对原文和任务" : current;
  return `<div class="work">
    <div class="line"><b>${escapeText(status[run.status] || label)}</b><small>用时 ${(run.elapsed ?? latest?.elapsed ?? 0).toFixed(1)} 秒</small></div>
    <div class="stages">${stages}</div></div>`;
}

async function analysisPanel(job, sources, panel) {
  const path = "assignments/" + job.id;
  const output = panel.querySelector(".output");
  const start = panel.querySelector(".analyze");
  const warning = panel.querySelector(".warning");
  const notes = main.querySelector("#notes");
  const noticeTab = main.querySelector('[data-view="notes"]');
  const gaps = sources.flatMap(source => source.gaps.map(gap => source.name + " · " + gap));
  function updateNotes(run) {
    const count = (run?.plan?.questions.length || 0) + gaps.length + (run?.issues.length || 0);
    noticeTab.textContent = count ? "注意事项 " + count : "注意事项";
    if (!run?.plan) notes.textContent = run?.status === "running" ? "正在核对作业要求…" : "完成智能拆解后可查看待确认问题。";
    const warnings = [...gaps,...(run?.issues || [])];
    notes.insertAdjacentHTML("afterbegin", warnings.map(text => `<p class="warning">${escapeText(text)}</p>`).join(""));
  }
  function fail(error) {
    warning.textContent = error.message;
    start.disabled = false;
  }
  async function refresh() {
    if (!panel.isConnected) return;
    try {
      const run = await api(path + "/analysis");
      if (!panel.isConnected) return;
      if (!run) {
        updateNotes(null);
        start.disabled = false;
        return;
      }
      const running = run.status === "running";
      start.disabled = running;
      start.textContent = running ? "正在分析…" : "重新分析";
      if (run.outdated && !running) {
        output.innerHTML = '<p class="hint">补充通知已生效。上次拆解早于本次更新，重新分析可核对最新材料。</p>';
        updateNotes(null);
        return;
      }
      const log = run.events.map(event => `<li>${event.elapsed}s · ${escapeText(event.summary)}</li>`).join("");
      const open = output.querySelector("details.log[open]");
      output.innerHTML = workProgress(run) + `<details class="log" ${open ? "open" : ""}><summary>工作记录</summary>
          <ul>${log}</ul></details>` +
        (run.status === "review" ? '<p class="warning">以下内容未通过校验，请对照原文核实。</p>' : "") +
        run.issues.map(issue => `<p class="warning">${escapeText(issue)}</p>`).join("") +
        renderPlan(run.plan, sources, new Map([...job.tasks,...job.cancelled].map(task => [task.original || task.name,task])), run.status === "review", notes);
      updateNotes(run);
      if (running) {
        setTimeout(refresh, 1200);
      } else if (run.plan?.tasks.length) {
        job.suggestions = run.plan.tasks;
        const actions = output.querySelector(".save-actions");
        const choices = [...output.querySelectorAll(".task-choice input:enabled")];
        if (!choices.length) {
          actions.innerHTML = '<p class="hint">已加入任务清单</p>';
          return;
        }
        const review = run.status === "review";
        actions.innerHTML = '<button class="primary full apply"></button>';
        const apply = output.querySelector(".apply");
        const modes = output.querySelector(".granularity");
        modes.innerHTML = '<button>按大项</button><button>按步骤</button>';
        modes.hidden = !choices.some(box => run.plan.tasks[Number(box.value)].steps.length);
        const drafts = choices.map(box => {
          const index = Number(box.value);
          const task = run.plan.tasks[index];
          return {index, box, group:box.closest(".choice-group"),name:task.title,
                  steps:[...task.steps], detailed:false, selected:task.steps.map(step => box.checked &&
                    !/^(选做|可选[：:，、）)]|自愿选做)|非必需项|不是必须项|不添加也不影响完成|配图自愿/.test(step.trim()))};
        });
        function selection() {
          const edits = {};
          for (const draft of drafts) {
            if (!draft.box.checked && !draft.box.indeterminate) continue;
            const steps = draft.detailed ? draft.steps.filter((_,i) => draft.selected[i]) : [];
            edits[draft.index] = {name:draft.name, steps};
          }
          return {indices:Object.keys(edits).map(Number), edits, reviewed:review};
        }
        function updateButton() {
          const count = Object.values(selection().edits).reduce((sum,edit) => sum + (edit.steps.length || 1),0);
          apply.disabled = !count;
          apply.textContent = count ? `${review ? "已核对，" : ""}保存为任务（${count}）` : "请勾选要保存的任务";
          [...modes.children].forEach((button,i) => {
            button.setAttribute("aria-pressed",drafts.every(d => !d.steps.length || d.detailed === Boolean(i)));
          });
        }
        function drawSteps(draft) {
          const {box, group, steps, selected} = draft;
          const container = group.querySelector(".step-choices");
          group.querySelector(".original-steps").hidden = draft.detailed && steps.length > 0;
          container.replaceChildren();
          box.indeterminate = false;
          if (draft.detailed && steps.length) {
            function sync() {
              box.checked = selected.every(Boolean);
              box.indeterminate = !box.checked && selected.some(Boolean);
              updateButton();
            }
            steps.forEach((step,i) => {
              const label = document.createElement("label");
              label.innerHTML = `<input type="checkbox"><span>${taskText(step)}</span>`;
              const input = label.querySelector("input");
              input.checked = selected[i];
              input.onchange = () => {
                selected[i] = input.checked;
                sync();
              };
              container.append(label);
            });
            sync();
          } else {
            updateButton();
          }
        }
        [...modes.children].forEach((button,i) => {
          button.onclick = () => {
            for (const draft of drafts) {
              if (draft.box.indeterminate) draft.box.checked = true;
              draft.detailed = Boolean(i);
              drawSteps(draft);
            }
          };
        });
        for (const draft of drafts) {
          draft.box.onchange = () => {
            draft.selected.fill(draft.box.checked);
            drawSteps(draft);
          };
          draft.group.querySelector(".edit-choice").onclick = () => {
            const current = draft.detailed ? draft.steps.filter((_,i) => draft.selected[i]) : [];
            editContent(draft.name,current,run.plan.tasks[draft.index].steps, edit => {
              draft.name = edit.name;
              draft.detailed = Boolean(edit.steps.length);
              if (draft.detailed) draft.steps = edit.steps;
              draft.selected = draft.steps.map(() => true);
              draft.box.checked = true;
              draft.group.querySelector("summary").textContent = edit.name;
              drawSteps(draft);
            });
          };
        }
        updateButton();
        apply.onclick = async () => {
          apply.disabled = true;
          start.disabled = true;
          try {
            await api(path + "/analysis/" + run.id + "/apply","POST",selection());
            await loadWorkspace();
            if (panel.isConnected) {
              render();
              document.querySelector(".panel").scrollIntoView({block:"start"});
            }
          } catch (error) {
            apply.disabled = false;
            fail(error);
          }
        };
      }
    } catch (error) {
      fail(error);
    }
  }
  start.onclick = async () => {
    start.disabled = true;
    warning.textContent = "";
    try {
      await api(path + "/analyze","POST");
      state.runs++;
      await refresh();
    } catch (error) {
      fail(error);
    }
  };
  await refresh();
}


