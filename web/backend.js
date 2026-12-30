const connected = location.protocol !== "file:" && !location.hostname.endsWith(".github.io") && !document.querySelector('meta[name="kexu-demo"]');

async function api(path, method = "GET", body, headers) {
  const options = { method, headers };
  if (body instanceof FormData) {
    options.body = body;
  } else if (body) {
    options.headers = {"Content-Type":"application/json"};
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch("/api/" + path, options);
  } catch {
    throw new Error("无法连接课序服务，请检查服务是否运行");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : "请求失败，请检查输入和文件大小后重试");
  }
  return data;
}

async function loadWorkspace() {
  const data = await api("workspace");
  const courseIds = data.courses.map(course => course.id);
  for (const job of data.jobs) {
    job.courseId = job.course;
    job.course = courseIds.indexOf(job.course);
  }
  state = {courses:data.courses.map(course => course.name), courseIds, jobs:data.jobs, runs:data.runs};
}

function sourceCards(sources) {
  return sources.map(source => {
    const warnings = source.gaps.map(gap => `<p class="warning">${escapeText(gap)}</p>`).join("");
    const blocks = source.blocks.map(block => `<small>${escapeText(block.location)}</small>
      <p class="original">${escapeText(block.text)}</p>`).join("");
    return `<section class="source"><b>${escapeText(source.name)}</b>${warnings}
      ${blocks ? `<details><summary class="blue">查看原文 · ${source.blocks.length} 个片段</summary>${blocks}</details>` : ""}
      </section>`;
  }).join("");
}

async function showMaterials(job) {
  const container = document.querySelector("#materials");
  try {
    const data = await api("assignments/" + job.id);
    if (!container.isConnected) return;
    container.innerHTML = sourceCards(data.sources);
    const panel = document.querySelector("#analysis");
    analysisPanel(job, data.sources, panel);
  } catch (error) {
    container.textContent = error.message;
    if (container.isConnected) document.querySelector("#analysis .warning").textContent = error.message;
  }
}

function uploadForm() {
  return `<label for="text">作业要求</label>
    <textarea id="text" placeholder="粘贴通知或作业说明，也可以只上传文件"></textarea>
    <input id="files" type="file" multiple accept=".docx,.pdf" hidden>
    <button class="blue full" id="choose-files" type="button">＋ 添加 Word 或 PDF</button>
    <small>支持多份 DOCX 和文字型 PDF，每份最多 20 MB</small>
    <div id="file-list"></div>
    <p class="warning" role="alert"></p>
    <button id="read" class="primary full">读取并预览材料 ›</button>
    <div id="preview"></div>`;
}

function setupUpload(form) {
  const files = [];
  const picker = form.querySelector("#files");
  const list = form.querySelector("#file-list");
  const text = form.querySelector("#text");
  const preview = form.querySelector("#preview");
  const warning = form.querySelector("[role=alert]");
  const read = form.querySelector("#read");
  form.querySelector("#choose-files").onclick = () => picker.click();
  function invalidate() {
    preview.replaceChildren();
    warning.textContent = "";
    read.hidden = false;
  }
  function updateFiles() {
    invalidate();
    list.innerHTML = files.map((file,index) =>
      `<div class="line"><span>${escapeText(file.name)}</span>
       <button type="button" class="blue" data-remove="${index}">移除</button></div>`).join("");
  }
  picker.onchange = () => {
    files.push(...picker.files);
    picker.value = "";
    updateFiles();
  };
  list.onclick = event => {
    if (event.target.dataset.remove === undefined) return;
    files.splice(Number(event.target.dataset.remove),1);
    updateFiles();
  };
  text.oninput = invalidate;
  form.onsubmit = async event => {
    event.preventDefault();
    if (read.hidden) return;
    warning.textContent = "";
    if (!text.value.trim() && !files.length) {
      warning.textContent = "请粘贴作业要求或添加文件";
      return;
    }
    const data = new FormData();
    data.append("text",text.value);
    for (const file of files) data.append("files",file);
    form.inert = true;
    read.textContent = "正在读取材料…";
    try {
      const result = await api("preview","POST",data);
      if (!form.isConnected) return;
      preview.innerHTML = sourceCards(result.sources);
      if (!result.token) {
        warning.textContent = "没有可保存的文字，请更换文件或补贴文字";
        return;
      }
      read.hidden = true;
      const partial = result.sources.some(source => source.gaps.length);
      preview.insertAdjacentHTML("beforeend",`
        <label for="draft">任务草稿（选填，每行一项）</label>
        <textarea id="draft" placeholder="可根据材料填写任务，或先保存材料"></textarea>
        <small>粘贴文字按句分条，附件仅提取原文和可识别的评分表。</small>
        <p class="warning" role="alert"></p>
        <button type="button" id="save" class="primary full">${partial ? "仅保存已读取内容" : "保存作业"}</button>`);
      const draft = preview.querySelector("#draft");
      draft.value = text.value.split(/[。；;\n]+/).map(item => item.trim()).filter(Boolean).join("\n");
      preview.querySelector("#save").onclick = async () => {
        if (!form.reportValidity()) return;
        const course = state.courseIds[form.querySelector("#course").value];
        const title = form.querySelector("#title").value.trim();
        const due = form.querySelector("#due").value || null;
        const tasks = draft.value.split("\n").filter(item => item.trim());
        form.inert = true;
        try {
          const saved = await api("assignments","POST",{
            token:result.token, course, title, due, tasks, accept_gaps:partial
          });
          await loadWorkspace();
          if (form.isConnected) location.hash = "/job/id" + saved.id;
        } catch (error) {
          preview.querySelector("[role=alert]").textContent = error.message;
        } finally {
          form.inert = false;
        }
      };
    } catch (error) {
      warning.textContent = error.message;
    } finally {
      form.inert = false;
      read.textContent = "读取并预览材料 ›";
      if (form.isConnected && preview.childElementCount) preview.scrollIntoView({block:"start"});
    }
  };
}

