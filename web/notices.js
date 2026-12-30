const changeNames = {add:"新增任务",review:"追加复查步骤",cancel:"取消任务",due:"修改截止日期",conflict:"待确认"};

function changeCards(job, record, preview) {
  return record.changes.map((change,index) => {
    const task = [...job.tasks,...job.cancelled].find(t => t.id === change.task_id);
    const origin = record.incoming.find(source => source.blocks.some(block => block.block_id === change.block_id));
    const date = change.kind === "due" && preview ? formatDay(job.due) + " → " + change.deadline : "";
    const selectable = change.kind !== "conflict" && preview;
    const included = !preview && record.selected.includes(index);
    return `<div class="change">
      <label>${selectable ? '<input type="checkbox" value="' + index + '" checked>' : ""}
        <span>${changeNames[change.kind]}${preview ? "" : included ? " · 已选择" : " · 未应用"}</span></label>
      ${task ? `<small>${escapeText(task.name)}${preview && task.done ? " · 已完成" : ""}</small>` : ""}
      <p>${escapeText(date || change.text)}</p>
      <small>${escapeText(origin?.name || "补充材料")} · 「${escapeText(change.quote)}」</small>
    </div>`;
  }).join("");
}

function setupNotices(job) {
  const path = "assignments/" + job.id + "/revisions";
  async function reload() {
    await loadWorkspace();
    modal.close();
    render();
  }
  main.querySelector("#history").onclick = async () => {
    modal.innerHTML = '<div class="revision"><div class="line"><h2>更新记录</h2><button class="blue">关闭</button></div><div class="history-list">正在读取…</div></div>';
    const list = modal.querySelector(".history-list");
    modal.querySelector("button").onclick = () => modal.close();
    modal.showModal();
    try {
      const records = await api(path);
      const latest = records.find(record => !record.undone);
      list.innerHTML = records.map(record => `<details>
        <summary>${new Date(record.created*1000).toLocaleString("zh-CN")} · ${record.undone ? "已撤销" : record.selected.length + " 项"}</summary>
        ${changeCards(job,record,false)}
        <details><summary>通知原文</summary>${sourceCards(record.incoming)}</details>
        ${latest === record ? '<button class="remove">撤销此次更新</button>' : ""}
      </details>`).join("") || '<p class="hint">暂无更新记录</p>';
      if (latest) list.querySelector(".remove").onclick = () => {
        confirmRemoval("撤销后将恢复上次更新前的相关任务和日期。", async () => {
          await api(path + "/" + latest.id + "/undo","POST");
          await reload();
        });
        modal.querySelector("h2").textContent = "撤销上次更新？";
        modal.querySelector(".destructive").textContent = "确认撤销";
      };
    } catch (error) {
      list.textContent = error.message;
    }
  };
  main.querySelector("#add-notice").onclick = () => {
    modal.innerHTML = `<div class="revision">
      <div class="line"><h2>补充通知</h2><button class="blue close">取消</button></div>
      <div class="notice-input">
        <label for="notice-text">新增要求</label>
        <textarea id="notice-text" placeholder="粘贴老师的补充通知，或添加新文件"></textarea>
        <label for="notice-files">添加材料 · DOCX / PDF</label>
        <input id="notice-files" type="file" accept=".docx,.pdf" multiple>
        <div class="read-notice"></div>
      </div>
      <div class="changes"></div>
      <p class="warning" role="alert"></p>
      <button class="primary full next">读取补充材料</button>
      <button class="blue full reset" hidden>返回修改</button>
    </div>`;
    const root = modal.querySelector(".revision");
    const input = root.querySelector(".notice-input");
    const text = root.querySelector("textarea");
    const files = root.querySelector("input");
    const read = root.querySelector(".read-notice");
    const changes = root.querySelector(".changes");
    const warning = root.querySelector(".warning");
    const next = root.querySelector(".next");
    const reset = root.querySelector(".reset");
    let token, record;
    function clear() {
      token = record = null;
      input.hidden = next.hidden = false;
      next.disabled = false;
      reset.hidden = true;
      next.textContent = "读取补充材料";
      read.textContent = changes.textContent = warning.textContent = "";
    }
    reset.onclick = text.oninput = files.onchange = clear;
    root.querySelector(".close").onclick = () => modal.close();
    next.onclick = async () => {
      const oldLabel = next.textContent;
      root.inert = true;
      warning.textContent = "";
      try {
        if (record) {
          const indices = [...changes.querySelectorAll("input:checked")].map(box => Number(box.value));
          if (!indices.length) throw new Error("请勾选要应用的变更");
          next.textContent = "正在保存…";
          await api(path + "/" + record.id + "/apply","POST",{indices});
          await reload();
        } else if (token) {
          next.textContent = "正在核对新旧要求…";
          record = await api(path,"POST",{token});
          if (!root.isConnected) return;
          input.hidden = true;
          reset.hidden = false;
          changes.innerHTML = '<h3>变更预览</h3>' + (changeCards(job,record,true) || "没有识别到新的要求");
          next.hidden = !changes.querySelector("input");
          next.textContent = "确认更新";
          modal.scrollTop = 0;
        } else {
          if (!text.value.trim() && !files.files.length) throw new Error("请填写文字或添加文件");
          next.textContent = "正在读取…";
          const data = new FormData();
          data.append("text",text.value);
          for (const file of files.files) data.append("files",file);
          const preview = await api("preview","POST",data);
          token = preview.token;
          read.innerHTML = sourceCards(preview.sources);
          if (!token) throw new Error("未读取到文字，请重新选择或补贴内容");
          read.insertAdjacentHTML("beforeend",'<p class="hint">分析时将向 DeepSeek 发送已有材料、任务与进度、日期及本次读取的通知。</p>');
          next.textContent = preview.sources.some(s => s.gaps.length) ? "仅对比已读取内容" : "对比新旧要求";
        }
      } catch (error) {
        next.textContent = oldLabel;
        warning.textContent = error.message;
      } finally {
        root.inert = false;
      }
    };
    modal.showModal();
  };
}
