// Decision history stays separate from the cached source asset.
let undoStack = [];
function decide(indices, action) {
  if (!indices.length) return;
  if(action==="trash" || action==="off"){
    const idSet=new Set(indices);
    const locked=indices.filter(i=>frames[i].locked).length;
    const uses=[["双图",pair()],["拼图",collageIndices()],["延时",active()]]
      .filter(([,a])=>a.some(i=>idSet.has(i))).map(([name])=>name);
    if(locked || action==="trash"){
      const message=(action==="trash"?"移入回收站":"排除")+" "+indices.length+" 张？"+
        (locked?" 将解除 "+locked+" 张锁定。":"")+(uses.length?" 影响当前选片："+uses.join("、"):"");
      if(!confirm(message)) return false;
    }
  }
  stop();
  undoStack.push(
    indices.map((i) => [i, off.has(i), frames[i].trash, frames[i].locked]),
  );
  if (undoStack.length > 40) undoStack.shift();
  for (const i of indices) {
    const f = frames[i];
    if (action === "lock") {
      f.locked = true;
      off.delete(i);
      f.trash = false;
    }
    if (action === "unlock") f.locked = false;
    if (action === "keep") {
      off.delete(i);
      f.trash = false;
    }
    if (action === "off" || action === "trash") {
      off.add(i);
      f.trash = action === "trash";
      f.locked = false;
    }
  }
  mode = 0;
  draw();
  return true;
}
function undo() {
  const rows = undoStack.pop();
  if (!rows) return say("暂无可撤销记录");
  for (const [i, disabled, trash, locked] of rows) {
    if (disabled) off.add(i);
    else off.delete(i);
    Object.assign(frames[i], { trash, locked });
  }
  draw();
}
function review() {
  modal(
    "批量复核",
    '<p>按取景范围内的 SCL 或 QA_PIXEL 估计筛选。未知质量和锁定帧不会自动勾选，回收站保留文件。</p><div class="row"><label>区域云量上限 %<input id="qc" type="number" min="0" max="100" value="5"></label><label>云影上限 %<input id="qs" type="number" min="0" max="100" value="3"></label></div><div class="row"><select id="qfilter"><option>全部素材</option><option>仅超标</option><option>质量未知</option><option>回收站</option><option>已排除</option></select><button id="selectAll">切换当前筛选全选</button></div><button id="autoPick">重新按规则选择</button><div id="quality"></div><div class="line"><small id="qn"></small><select id="decision"><option value="off">排除选中</option><option value="keep">恢复选中</option><option value="lock">锁定保留</option><option value="unlock">取消锁定</option><option value="trash">移入回收站</option></select></div>',
    "应用",
    () => {
      const a=chosen();
      const list=picks();
      if(!list.length && !$("quality").textContent) return;
      const hidden=a.length-list.filter(x=>x.checked).length;
      if(hidden && !confirm("还包括筛选外的 "+hidden+" 张，确认处理全部 "+a.length+" 张？")) return;
      if (!a.length) {
        $("qn").textContent = "请至少勾选一张";
        return;
      }
      if(!decide(a, $("decision").value)) return;
      closeDlg();
      say("已处理 "+a.length+" 张，可撤销");
    },
  );
  const manual=new Map();
  function chosen(){
    const c=$("qc").valueAsNumber,s=$("qs").valueAsNumber;
    return ids.filter(i=>manual.get(i)??(frames[i].cloud!=null &&
      (frames[i].cloud>c || frames[i].shadow>s) && !off.has(i) && !frames[i].locked));
  }
  const picks = () => [...$("quality").querySelectorAll("input")];
  function count() {
    const list = picks();
    let checked = 0;
    for (let i = 0; i < list.length; i++) if (list[i].checked) checked++;
    $("qn").textContent =
      "已勾选 " + checked + " / " + list.length + "（本页） · 全部 " + chosen().length + " 张";
  }
  function rebuild() {
    const c = $("qc").valueAsNumber,
      s = $("qs").valueAsNumber;
    if (!(c >= 0 && s >= 0 && c <= 100 && s <= 100)) {
      $("quality").replaceChildren();
      $("qn").textContent = "阈值应在 0–100";
      return;
    }
    const set = $("qfilter").selectedIndex;
    const selected=new Set(chosen());
    const box = $("quality");
    box.innerHTML =
      ids
        .map((i) => {
          const f = frames[i],
            unknown = f.cloud == null,
            bad = !unknown && (f.cloud > c || f.shadow > s);
          if (![true, bad, unknown, f.trash, off.has(i)][set]) return "";
          return `<label class="row"><input type="checkbox" value="${i}" ${selected.has(i) ? "checked" : ""}><img loading="lazy" decoding="async" width="45" height="55" style="object-fit:cover" ${thumbAttr(i)}><span>${escapeHTML(date(i))} · ${f.trash ? "回收站" : off.has(i) ? "已排除" : f.locked ? "锁定" : bad ? "超标" : "入选"}<br><small>${unknown ? (f.cloudMode === "catalog" && Number.isFinite(f.catalogCloud) ? "图幅最大云量 " + f.catalogCloud.toFixed(1) + "% · 区域未知" : "质量未知") : (f.cloudMode === "fast" ? "快速估算云 " : "云 ") + f.cloud.toFixed(1) + "% · 云影 " + f.shadow.toFixed(1) + "%"}</small></span></label>`;
        })
        .join("") || "<p>此筛选无素材</p>";
    observeThumbs(box);
    count();
  }
  let debounceTimer = 0;
  const scheduleRebuild = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(rebuild, 150);
  };
  $("dlg").addEventListener("close", () => clearTimeout(debounceTimer), { once: true });
  $("qfilter").onchange = rebuild;
  $("qc").oninput = $("qs").oninput = scheduleRebuild;
  $("qc").onchange = $("qs").onchange = () => { clearTimeout(debounceTimer); rebuild(); };
  $("quality").onchange = e=>{manual.set(+e.target.value,e.target.checked);count();};
  $("autoPick").onclick=()=>{manual.clear();rebuild();};
  $("selectAll").onclick = () => {
    const list = picks(),
      on = list.some((x) => !x.checked);
    list.forEach(x=>{x.checked=on;manual.set(+x.value,on);});
    count();
  };
  rebuild();
}
