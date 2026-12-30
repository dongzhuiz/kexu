function confirmRemoval(description, remove) {
  modal.innerHTML = `<h2>确认删除？</h2>
    <p class="hint"></p><p class="warning" role="alert"></p>
    <div class="line"><button class="blue cancel">取消</button>
    <button class="primary destructive">确认删除</button></div>`;
  modal.querySelector(".hint").textContent = description;
  modal.querySelector(".cancel").onclick = () => modal.close();
  const submit = modal.querySelector(".destructive");
  submit.onclick = async () => {
    submit.disabled = true;
    try {
      await remove();
      modal.close();
    } catch (error) {
      modal.querySelector(".warning").textContent = error.message;
      submit.disabled = false;
    }
  };
}

function manageItem(course, job) {
  const kind = job ? "作业" : "课程";
  const name = job ? job.title : state.courses[course];
  const path = job ? "assignments/" + job.id : "courses/" + state.courseIds[course];
  modal.innerHTML = `<form>
    <h2>编辑${kind}</h2><label for="rename">${kind}名称</label>
    <input id="rename" maxlength="${job ? 80 : 32}" required autofocus>
    ${job ? '<label for="change-date">截止日期（选填）</label><input type="date" id="change-date">' : ""}
    <button type="button" class="remove">删除${kind}</button>
    <p class="warning" role="alert"></p>
    <div class="line"><button type="button" class="blue cancel">取消</button>
    <button class="primary">保存修改</button></div></form>`;
  const title = modal.querySelector("#rename");
  const date = modal.querySelector("#change-date");
  title.value = name;
  if (date && job.due !== null) date.valueAsNumber = job.due * 86400000;
  modal.querySelector(".cancel").onclick = () => modal.close();
  modal.querySelector(".remove").onclick = () => {
    const count = state.jobs.filter(item => item.course === course).length;
    const description = job ? `将删除「${name}」及其任务、材料与分析记录。此操作无法撤销。` :
      `将删除「${name}」及其下的 ${count} 份作业、任务、材料与分析记录。此操作无法撤销。`;
    confirmRemoval(description, async () => {
      await api(job ? path : path + "?count=" + count,"DELETE");
      await loadWorkspace();
      location.replace(job ? "#/course/id" + job.courseId : "#/");
    });
  };
  modal.querySelector("form").onsubmit = async event => {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    try {
      const value = title.value.trim();
      await api(path,"PUT",job ? {title:value,due:date.value || null} : {name:value});
      if (job) {
        job.title = value;
        job.due = date.value ? date.valueAsNumber / 86400000 : null;
      } else {
        state.courses[course] = value;
      }
      modal.close();
      render();
    } catch (error) {
      modal.querySelector(".warning").textContent = error.message;
      submit.disabled = false;
    }
  };
  modal.showModal();
}

function removeTask(job, task) {
  confirmRemoval(`将删除「${task.name}」及其步骤和完成记录。`,async () => {
    await api(`assignments/${job.id}/tasks/${task.id}`,"DELETE");
    job.tasks = job.tasks.filter(item => item.id !== task.id);
    render();
  });
}

function setupManagement(job) {
  const tabs = main.querySelectorAll(".tabs button");
  for (const tab of tabs) {
    tab.onclick = () => {
      for (const other of tabs) {
        other.setAttribute("aria-pressed", other === tab);
        document.getElementById(other.dataset.view).hidden = other !== tab;
      }
      document.getElementById("analysis").hidden = tab.dataset.view !== "tasks";
    };
  }
  main.querySelector(".manage-job").onclick = () => manageItem(job.course, job);
  main.querySelector(".add-task").onclick = () => {
    editContent("", [], [], async edit => {
      const task = await api(`assignments/${job.id}/tasks`,"POST",edit);
      const split = job.tasks.findIndex(t => t.findingKey);
      job.tasks.splice(split < 0 ? job.tasks.length : split,0,task);
      render();
    });
  };
  const list = main.querySelector("#tasks");
  const rows = [...list.querySelectorAll(".saved-task")];
  const fold = list.querySelector(".fold");
  if (fold) {
    const groups = [...list.querySelectorAll(".step-list")];
    fold.disabled = !groups.length;
    fold.style.visibility = groups.length ? "visible" : "hidden";
    function syncFold() {
      fold.textContent = groups.some(group => group.open) ? "收起步骤" : "展开步骤";
    }
    rows.forEach((row,index) => {
      const group = row.querySelector(".step-list");
      if (group) group.ontoggle = () => {
        job.tasks[index].collapsed = !group.open;
        syncFold();
      };
    });
    syncFold();
    fold.onclick = () => {
      const expand = !groups.some(group => group.open);
      for (const group of groups) group.open = expand;
    };
    list.querySelector(".jump").onclick = () => main.querySelector("#analysis").scrollIntoView();
  }
  const split = job.tasks.findIndex(t => t.findingKey);
  function withinGroup(from,to) {
    return from < split ? Math.min(to,split-1) : Math.max(to,split);
  }
  async function move(from, to) {
    to = withinGroup(from,to);
    if (to === from || to < 0 || to >= rows.length) return;
    const ordered = job.tasks.slice();
    ordered.splice(to,0,ordered.splice(from,1)[0]);
    list.inert = true;
    try {
      await api(`assignments/${job.id}/order`,"PUT",ordered.map(task => task.id));
      job.tasks = ordered;
      if (list.isConnected) {
        render();
        main.querySelectorAll(".grip")[to].focus();
      }
    } catch (error) {
      list.inert = false;
      document.querySelector("#message").textContent = error.message;
    }
  }
  rows.forEach((row, index) => {
    const handle = row.querySelector(".grip");
    if (!handle) return;
    handle.onkeydown = event => {
      if (!["ArrowUp","ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      move(index,index + (event.key === "ArrowUp" ? -1 : 1));
    };
    handle.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      handle.setPointerCapture(event.pointerId);
      let target = index;
      let y = event.clientY;
      let frame;
      row.classList.add("dragging");
      function track() {
        const scroll = y < 60 ? -10 : y > innerHeight - 60 ? 10 : 0;
        if (scroll) window.scrollBy(0,scroll);
        const hit = rows.findIndex(item => item.getBoundingClientRect().bottom > y);
        target = withinGroup(index,hit < 0 ? rows.length - 1 : hit);
        rows.forEach((item,i) => {
          item.classList.toggle("drop-before",i === target && target < index);
          item.classList.toggle("drop-after",i === target && target > index);
        });
        frame = requestAnimationFrame(track);
      }
      function stop() {
        cancelAnimationFrame(frame);
        rows.forEach(item => item.classList.remove("dragging","drop-before","drop-after"));
        handle.onpointermove = null;
        handle.onlostpointercapture = null;
        handle.onpointerup = null;
      }
      handle.onpointermove = e => { y = e.clientY; };
      handle.onlostpointercapture = stop;
      handle.onpointerup = e => {
        y = e.clientY;
        cancelAnimationFrame(frame);
        track();
        stop();
        move(index,target);
      };
      track();
    };
  });
}
