function welcome() {
  return `<section class="panel welcome">
    <div class="welcome-mark">${icon("mark")}</div>
    <h2>欢迎使用课序</h2>
    <p>把一份复杂的作业，变成今天就能开始的任务。</p>
    <ol><li>添加课程，粘贴作业要求或上传文件</li><li>确认智能拆解结果，按计划逐项完成</li><li>提交前核对成果，补上遗漏的内容</li></ol>
    <a class="primary" href="#/new">创建第一份作业 ${icon("next")}</a>
    <button class="blue sample">体验示例课程</button>
    <p class="warning" role="alert"></p></section>`;
}

function bindSample() {
  const button = main.querySelector(".sample");
  button.onclick = async () => {
    const error = button.closest("section").querySelector('[role="alert"]');
    button.disabled = true;
    try {
      const {course} = await api("sample","POST");
      await loadWorkspace();
      if (button.isConnected) location.hash = "#/course/id" + course;
    } catch (e) { error.textContent = e.message; }
    finally { button.disabled = false; }
  };
}

function settingsPage() {
  main.innerHTML = header("设置") + `<div class="settings">
    <section class="panel"><div class="line"><h2>模型连接</h2><button class="blue test">测试连接</button></div>
    <b id="model">DeepSeek</b><p class="hint status" role="status">正在读取配置…</p>
    <small>测试只查询模型列表，不发送作业内容。</small></section>
    <section class="panel"><h2>备份与恢复</h2>
    <p class="hint">${state.courses.length} 门课程 · ${state.jobs.length} 份作业 · ${state.runs} 次运行</p>
    <p class="hint">备份包含任务进度、已读取的材料文字、通知和智能体记录。请妥善保管，原始附件和密钥需单独保存。</p>
    <div class="backup-actions"><button class="primary export">导出备份</button>
    <button class="suggest-add import">恢复备份</button></div>
    <input type="file" accept=".json" hidden><p class="hint feedback" role="status"></p></section>
    <section class="panel"><div class="line"><h2>示例课程</h2><button class="blue sample">体验示例课程</button></div>
    <p class="hint">通过项目报告和课堂演示两份作业体验任务规划。首次点击会添加一门课程，之后可在课程页删除。</p>
    <p class="warning" role="alert"></p></section>
    <p class="hint version"></p></div>`;
  bindSample();
  const root = main.querySelector(".settings");
  const status = root.querySelector(".status");
  const test = root.querySelector(".test");
  test.disabled = true;
  api("settings").then(info => {
    root.querySelector("#model").textContent = "DeepSeek · " + info.model;
    root.querySelector(".version").textContent = "课序 v" + info.version + " · 数据保存在本机";
    status.textContent = info.configured ? "已配置密钥，尚未测试连接" : "请在项目 .env 文件中填写 DEEPSEEK_API_KEY";
    test.disabled = false;
  }).catch(e => status.textContent = e.message);
  test.onclick = async () => {
    test.disabled = true;
    status.textContent = "正在连接 DeepSeek…";
    try {
      const result = await api("settings/test","POST");
      status.textContent = result.available ? "连接正常，已找到当前模型" : "连接正常，列表中未找到当前模型，请检查模型名称";
    } catch (e) { status.textContent = e.message; }
    finally { test.disabled = false; }
  };
  const feedback = root.querySelector(".feedback");
  const input = root.querySelector("input");
  const save = root.querySelector(".export");
  save.onclick = async () => {
    save.disabled = true;
    feedback.textContent = "正在准备备份…";
    try {
      const response = await fetch("/api/backup",{cache:"no-store"});
      if (!response.ok) throw new Error((await response.json()).detail);
      const a = document.createElement("a");
      a.download = "课序备份-" + new Date().toISOString().replace(/[:.]/g,"-") + ".json";
      a.href = URL.createObjectURL(await response.blob());
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href),60000);
      feedback.textContent = "已请求下载，请在浏览器下载列表中查看。";
    } catch (e) { feedback.textContent = "导出失败，" + e.message; }
    finally { save.disabled = false; }
  };
  const load = root.querySelector(".import");
  load.onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    input.value = "";
    const data = new FormData();
    data.append("file",file);
    load.disabled = true;
    feedback.textContent = "正在检查文件…";
    try {
      const info = await api("restore","POST",data);
      if (!root.isConnected) return;
      feedback.textContent = "";
      modal.innerHTML = `<h2>恢复这份备份？</h2>
        <p class="hint">${escapeText(info.created)} · ${info.courses} 门课程 · ${info.jobs} 份作业 · ${info.tasks} 项任务 · ${info.runs} 次运行</p>
        <p class="hint">这将覆盖本机当前全部课程和作业。系统会先将现有数据保存到 data/backups 文件夹。请先关闭其他课序标签页，只恢复自己信任的备份。</p>
        <p class="warning" role="alert"></p><div class="line"><button class="blue cancel">取消</button>
        <button class="primary destructive">确认覆盖</button></div>`;
      modal.querySelector(".cancel").onclick = () => modal.close();
      const confirm = modal.querySelector(".destructive");
      confirm.onclick = async () => {
        modal.inert = true;
        modal.oncancel = e => e.preventDefault();
        try {
          const result = await api("restore","POST",data,{"X-Kexu-Restore":info.digest});
          modal.close();
          await loadWorkspace();
          render();
          main.querySelector(".feedback").textContent = "恢复成功。原数据已保存到 data/backups/" + result.saved;
        } catch (e) {
          if (modal.open) modal.querySelector(".warning").textContent = e.message;
          else location.reload();
        } finally { modal.inert = false; modal.oncancel = null; }
      };
      modal.showModal();
    } catch (e) { feedback.textContent = e.message; }
    finally { load.disabled = false; }
  };
}
