import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

if (!window._audioInpaintSpaceHooked) {
  window._audioInpaintSpaceHooked = true;
  window.addEventListener("keydown", (e) => {
    if (e.code !== "Space") return;
    const tag = document.activeElement ? document.activeElement.tagName : "";
    const isTextInput = tag === "TEXTAREA" || (tag === "INPUT" && document.activeElement.type !== "range");
    if (isTextInput || (document.activeElement && document.activeElement.isContentEditable)) {
      return;
    }

    const selected = app.canvas && app.canvas.selected_nodes ? Object.values(app.canvas.selected_nodes) : [];
    let activeNode = selected.find(node => node && node.comfyClass === "AudioInpaintRegionSelector");

    if (!activeNode && window._activeAudioInpaintNode && app.graph.getNodeById(window._activeAudioInpaintNode.id)) {
      activeNode = window._activeAudioInpaintNode;
    }

    if (activeNode && activeNode.togglePlayback) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      activeNode.togglePlayback();
    }
  }, true);
}

app.registerExtension({
  name: "MultiForge.AudioInpaintRegionSelector",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "AudioInpaintRegionSelector") return;
    const orig = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      if (orig) orig.apply(this, arguments);
      const n = this;
      window._activeAudioInpaintNode = n;
      window._activeAudioNode = null;

      n.peaksA = new Array();
      n.peaksB = new Array();
      n.bufA = null;
      n.bufB = null;
      n.durA = 10;
      n.durB = 0;
      n.hasB = false;

      n.zoom = 1.0;
      n.scrollRatio = 0.0;
      n.snapBeats = true;
      n.isDragging = null;
      n.wasPlayingOnDrag = false;
      n.cursorTime = 0.0;
      n.playhead = null;
      n.badgeRectB = null;

      let logicalW = 540;
      let logicalH = 175;
      let lastAppliedScale = 0;

      const getW = name => n.widgets.find(w => w.name === name);
      const bpmW = getW("bpm");
      const pbW = getW("pad_before"), paW = getW("pad_after");
      const trimAStartW = getW("trim_a_start_bars"), trimAEndW = getW("trim_a_end_bars");
      const trimBStartW = getW("trim_b_start_bars"), trimBEndW = getW("trim_b_end_bars");
      const offsetBW = getW("offset_b_bars");
      const sW = getW("region_start"), eW = getW("region_end");
      const en2W = getW("enable_region_2");
      const s2W = getW("region_2_start"), e2W = getW("region_2_end");

      const box = document.createElement("div");
      box.style.cssText = "display:flex;flex-direction:column;gap:6px;padding:8px;background:#16181d;border:1px solid #2c313c;border-radius:8px;margin-top:4px;font-family:Inter,system-ui,-apple-system,sans-serif;box-sizing:border-box;width:100%;height:100%;overflow:hidden;-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision";
      box.addEventListener("mousedown", () => {
        window._activeAudioInpaintNode = n;
        window._activeAudioNode = null;
      });

      const bar = document.createElement("div");
      bar.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:11px;background:#1f232b;padding:4px 8px;border-radius:4px;gap:6px;flex-shrink:0;flex-wrap:wrap";
      const zB = document.createElement("span"); zB.style.cssText = "color:#fbbf24;font-weight:700;font-variant-numeric:tabular-nums";
      const z2B = document.createElement("span"); z2B.style.cssText = "color:#e879f9;font-weight:700;font-variant-numeric:tabular-nums;display:none";
      const cB = document.createElement("span"); cB.style.cssText = "color:#f87171;font-weight:700;font-variant-numeric:tabular-nums";
      const pTimeB = document.createElement("span"); pTimeB.style.cssText = "color:#ffffff;font-weight:700;font-variant-numeric:tabular-nums;min-width:72px;display:inline-block";
      const tB = document.createElement("span"); tB.style.cssText = "color:#60a5fa;font-weight:700;font-variant-numeric:tabular-nums";

      const zoomBox = document.createElement("div");
      zoomBox.style.cssText = "display:flex;gap:3px;align-items:center";
      const mkMini = (txt, bg, fn) => {
        const b = document.createElement("button");
        b.textContent = txt;
        b.style.cssText = "padding:2px 6px;background:" + bg + ";color:#e2e8f0;border:1px solid #475569;border-radius:3px;cursor:pointer;font-size:10px;font-weight:700";
        b.onclick = (e) => { b.blur(); fn(e); };
        return b;
      };

      const snapBtn = mkMini("🧲 1/4 Bar", "#0f766e", () => {
        n.snapBeats = !n.snapBeats;
        snapBtn.textContent = n.snapBeats ? "🧲 1/4 Bar" : "🧲 Free";
        snapBtn.style.background = n.snapBeats ? "#0f766e" : "#2c323d";
      });

      zoomBox.append(
        snapBtn,
        mkMini("🔍-", "#2c323d", () => { n.zoom = Math.max(1, +(n.zoom / 1.5).toFixed(2)); clampScroll(); draw(); }),
        mkMini("1x", "#2c323d", () => { n.zoom = 1.0; n.scrollRatio = 0; clampScroll(); draw(); }),
        mkMini("🔍+", "#2c323d", () => { n.zoom = Math.min(20, +(n.zoom * 1.5).toFixed(2)); clampScroll(); draw(); })
      );
      bar.append(zB, z2B, cB, pTimeB, tB, zoomBox);
      box.appendChild(bar);

      const canvasWrap = document.createElement("div");
      canvasWrap.style.cssText = "position:relative;width:100%;flex:1;min-height:80px;background:#0f1115;border-radius:6px;border:1px solid #2a2f3a;overflow:hidden";

      const cv = document.createElement("canvas");
      cv.style.cssText = "width:100%;height:100%;cursor:pointer;display:block";
      canvasWrap.appendChild(cv);
      box.appendChild(canvasWrap);

      const scrollInput = document.createElement("input");
      scrollInput.type = "range";
      scrollInput.min = "0";
      scrollInput.max = "1000";
      scrollInput.value = "0";
      scrollInput.style.cssText = "width:100%;height:6px;cursor:pointer;accent-color:#3b82f6;flex-shrink:0;outline:none";
      scrollInput.oninput = () => {
        n.scrollRatio = Number(scrollInput.value) / 1000;
        draw();
      };
      scrollInput.onchange = () => scrollInput.blur();
      scrollInput.addEventListener("mouseup", () => scrollInput.blur());
      box.appendChild(scrollInput);

      const row = document.createElement("div");
      row.style.cssText = "display:flex;gap:5px;flex-shrink:0";
      const mkBtn = (txt, bg, fn) => {
        const b = document.createElement("button");
        b.textContent = txt;
        b.style.cssText = "flex:1;padding:6px 4px;background:" + bg + ";color:#f3f4f6;border:1px solid #444;border-radius:5px;cursor:pointer;font-size:11px;font-weight:600";
        b.onclick = (e) => {
          b.blur();
          window._activeAudioInpaintNode = n;
          window._activeAudioNode = null;
          fn(e);
        };
        return b;
      };

      const getBarSec = () => 240.0 / Math.max(30, bpmW ? bpmW.value : 132);
      const getTrimAStartSec = () => (trimAStartW ? trimAStartW.value : 0) * getBarSec();
      const getTrimAEndSec = () => (trimAEndW ? trimAEndW.value : 0) * getBarSec();
      const getTrimBStartSec = () => (trimBStartW ? trimBStartW.value : 0) * getBarSec();
      const getTrimBEndSec = () => (trimBEndW ? trimBEndW.value : 0) * getBarSec();
      const getOffsetBSec = () => (offsetBW ? offsetBW.value : 0) * getBarSec();

      const getEffA = () => Math.max(0.05, n.durA - getTrimAStartSec() - getTrimAEndSec());
      const getEffB = () => n.hasB ? Math.max(0.05, n.durB - getTrimBStartSec() - getTrimBEndSec()) : 0;

      const getLayout = () => {
        const pb = pbW.value;
        const pa = paW.value;
        const effA = getEffA();
        const effB = getEffB();
        const tA1 = pb;
        const tA2 = pb + effA;

        if (!n.hasB) {
          const contentEnd = tA2;
          return { pb, pa, effA, effB: 0, tA1, tA2, tB1: tA2, tB2: tA2, contentEnd, T: Math.max(0.1, contentEnd + pa) };
        }

        const tB1 = Math.max(tA1, tA2 + getOffsetBSec());
        const tB2 = tB1 + effB;
        const contentEnd = Math.max(tA2, tB2);
        return { pb, pa, effA, effB, tA1, tA2, tB1, tB2, contentEnd, T: Math.max(0.1, contentEnd + pa) };
      };

      const tot = () => getLayout().T;

      const clampScroll = () => {
        if (n.zoom <= 1.0) n.scrollRatio = 0;
        n.scrollRatio = Math.max(0, Math.min(1, n.scrollRatio));
        scrollInput.value = String(Math.round(n.scrollRatio * 1000));
      };

      const extractPeaks = (buffer) => {
        const d = buffer.getChannelData(0);
        const S = 2400;
        const B = Math.max(1, Math.floor(d.length / S));
        const pk = new Array();
        for (let i = 0; i < S; i++) {
          let m = 0;
          for (let j = 0; j < B; j++) {
            const val = d.at(i * B + j);
            if (val !== undefined && Math.abs(val) > m) m = Math.abs(val);
          }
          pk.push(m);
        }
        return pk;
      };

      const fetchAndDecode = async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error("HTTP " + res.status);
        const buf = await res.arrayBuffer();
        const tempCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 44100 });
        const decoded = await tempCtx.decodeAudioData(buf);
        await tempCtx.close();
        return decoded;
      };

      const resolveInputSource = (slotIdx) => {
        if (!n.inputs || slotIdx >= n.inputs.length) return null;
        let linkId = n.inputs.at(slotIdx).link;
        let trimParams = null;
        let srcNode = null;

        while (linkId !== null && linkId !== undefined) {
          const link = app.graph.links.get ? app.graph.links.get(linkId) : app.graph.links[linkId];
          if (!link) break;
          const candidate = app.graph.getNodeById(link.origin_id);
          if (!candidate) break;

          const cType = candidate.comfyClass || candidate.type || "";
          const getVal = (wName, def) => {
            const w = candidate.widgets ? candidate.widgets.find(x => x.name === wName) : null;
            return w ? Number(w.value) : def;
          };

          if (cType === "Reroute" && candidate.inputs && candidate.inputs.length) {
            linkId = candidate.inputs.at(0).link;
          } else if (cType === "TrimAudioDuration" && candidate.inputs && candidate.inputs.length) {
            // Стандартная нода ComfyUI TrimAudioDuration (start_index, duration)
            trimParams = {
              start_sec: Math.max(0, getVal("start_index", 0)),
              duration_sec: Math.max(0, getVal("duration", 0)),
              pad_before: 0,
              pad_after: 0,
            };
            linkId = candidate.inputs.at(0).link;
          } else if (cType === "MultiForge_AudioTrimPad" && candidate.inputs && candidate.inputs.length) {
            trimParams = {
              start_sec: Math.max(0, getVal("start_time", 0)),
              duration_sec: Math.max(0, getVal("duration", 0)),
              pad_before: Math.max(0, getVal("pad_before", 0)),
              pad_after: Math.max(0, getVal("pad_after", 0)),
            };
            linkId = candidate.inputs.at(0).link;
          } else {
            srcNode = candidate;
            break;
          }
        }

        if (!srcNode || !srcNode.widgets) return null;
        const audioWidget = srcNode.widgets.find(w => w.name === "audio");
        if (!audioWidget || !audioWidget.value) return null;
        let filename = audioWidget.value, subfolder = "";
        const slashIdx = Math.max(filename.lastIndexOf("/"), filename.lastIndexOf(String.fromCharCode(92)));
        if (slashIdx !== -1) {
          subfolder = filename.substring(0, slashIdx);
          filename = filename.substring(slashIdx + 1);
        }

        if (trimParams) {
          const qs = new URLSearchParams({
            filename,
            subfolder,
            start_sec: String(trimParams.start_sec),
            duration_sec: String(trimParams.duration_sec),
            pad_before: String(trimParams.pad_before),
            pad_after: String(trimParams.pad_after),
          });
          return api.apiURL("/multiforge/preview_trimmed_audio?" + qs.toString());
        }

        return api.apiURL("/view?filename=" + encodeURIComponent(filename) + "&subfolder=" + encodeURIComponent(subfolder) + "&type=input");
      };

      const syncFromInputs = async (silent = false) => {
        const urlA = resolveInputSource(0);
        const urlB = resolveInputSource(1);
        if (!urlA) {
          if (!silent) alert("Connect a LoadAudio, TrimAudioDuration, or Audio Trim & Pad node to the 'audio' input.");
          return;
        }
        try {
          loadBtn.textContent = "⏳...";
          actx = null;
          n.bufA = await fetchAndDecode(urlA);
          n.durA = n.bufA.duration;
          n.peaksA = extractPeaks(n.bufA);

          if (urlB) {
            n.bufB = await fetchAndDecode(urlB);
            n.durB = n.bufB.duration;
            n.peaksB = extractPeaks(n.bufB);
            n.hasB = true;
          } else {
            n.bufB = null;
            n.durB = 0;
            n.peaksB = new Array();
            n.hasB = false;
          }
          if (n.saveWaveCache) n.saveWaveCache();
          draw();
        } catch (err) {
          console.error(err);
          if (!silent) alert("Failed to load waveform directly. Run the workflow once.");
        } finally {
          loadBtn.textContent = "🔄 Waves";
        }
      };


      const loadBtn = mkBtn("🔄 Waves", "#0f766e", () => syncFromInputs(false));
      const bridgeBtn = mkBtn("🌉 Bridge", "#262b36", () => {
        const barSec = getBarSec();
        const L = getLayout();
        if (n.hasB && L.tB2 < L.tA2 && en2W && en2W.value) {
          sW.value = +Math.max(0, L.tB1 - barSec * 0.5).toFixed(2);
          eW.value = +Math.min(L.T, L.tB1 + barSec * 0.5).toFixed(2);
          s2W.value = +Math.max(0, L.tB2 - barSec * 0.5).toFixed(2);
          e2W.value = +Math.min(L.T, L.tB2 + barSec * 0.5).toFixed(2);
          n.cursorTime = +Math.max(0, sW.value - barSec).toFixed(2);
        } else {
          const gapSec = n.hasB ? Math.max(0, L.tB1 - L.tA2) : 0;
          const stitchPoint = n.hasB ? (L.tB1 - gapSec / 2) : L.tA2;
          const halfWin = n.hasB ? Math.max(barSec * 0.5, gapSec / 2 + barSec * 0.5) : barSec;
          sW.value = +Math.max(0, stitchPoint - halfWin).toFixed(2);
          eW.value = +Math.min(L.T, stitchPoint + halfWin).toFixed(2);
          n.cursorTime = +Math.max(0, sW.value - barSec).toFixed(2);
        }
        draw();

      });
      const resetBtn = mkBtn("↺ Reset Trim", "#262b36", () => {
        if (trimAStartW) trimAStartW.value = 0;
        if (trimAEndW) trimAEndW.value = 0;
        if (trimBStartW) trimBStartW.value = 0;
        if (trimBEndW) trimBEndW.value = 0;
        if (offsetBW) offsetBW.value = 0;
        n.setDirtyCanvas(true, true);
        if (app.graph) app.graph.setDirtyCanvas(true, true);
        draw();
      });

      row.append(
        loadBtn,
        mkBtn("◀ Start", "#262b36", () => {
          const T = tot();
          sW.value = 0;
          eW.value = +Math.min(T, pbW.value > 0 ? pbW.value : 4.0).toFixed(2);
          draw();
        }),
        bridgeBtn,
        mkBtn("End ▶", "#262b36", () => {
          const L = getLayout();
          sW.value = +(paW.value > 0 ? L.contentEnd : Math.max(0, L.T - 4)).toFixed(2);
          eW.value = +L.T.toFixed(2);
          draw();
        })
      );


      let actx = null, activeSources = new Array(), raf = null, isPlaying = false;
      const clearSources = () => {
        activeSources.forEach(s => {
          s.onended = null;
          try { s.stop(); } catch (e) { }
        });
        activeSources = new Array();
        if (raf) { cancelAnimationFrame(raf); raf = null; }
      };
      const stop = () => {
        clearSources();
        isPlaying = false;
        n.playhead = null;
        pBtn.textContent = "▶ Play";
        pBtn.style.background = "#2563eb";
        draw();
      };
      const scheduleSegment = (buffer, startTimeline, durTimeline, trimStartSec, t0, startCursor, prevLast) => {
        const segEnd = startTimeline + durTimeline;
        if (startCursor >= segEnd || durTimeline <= 0.01) return prevLast;
        const delay = Math.max(0, startTimeline - startCursor);
        const offsetInSeg = Math.max(0, startCursor - startTimeline);
        const bufOffset = trimStartSec + offsetInSeg;
        const playDur = Math.min(durTimeline - offsetInSeg, buffer.duration - bufOffset);
        if (playDur <= 0.01 || bufOffset >= buffer.duration) return prevLast;
        const src = actx.createBufferSource();
        src.buffer = buffer;
        src.connect(actx.destination);
        src.start(t0 + delay, bufOffset, playDur);
        activeSources.push(src);
        return src;
      };
      const startPlayback = async () => {
        if (!n.bufA) return;
        clearSources();
        const L = getLayout();
        if (n.cursorTime >= L.contentEnd) {
          stop();
          return;
        }
        if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: n.bufA.sampleRate });
        if (actx.state === "suspended") await actx.resume();
        const t0 = actx.currentTime;
        const startCursor = n.cursorTime;
        let lastSrc = null;
        if (!n.hasB || !n.bufB) {
          lastSrc = scheduleSegment(n.bufA, L.tA1, L.effA, getTrimAStartSec(), t0, startCursor, lastSrc);
        } else {
          const aLeftDur = Math.max(0, Math.min(L.tA2, L.tB1) - L.tA1);
          lastSrc = scheduleSegment(n.bufA, L.tA1, aLeftDur, getTrimAStartSec(), t0, startCursor, lastSrc);
          lastSrc = scheduleSegment(n.bufB, L.tB1, L.effB, getTrimBStartSec(), t0, startCursor, lastSrc);
          if (L.tA2 > L.tB2) {
            const aRightDur = L.tA2 - L.tB2;
            const aRightTrimStart = getTrimAStartSec() + (L.tB2 - L.tA1);
            lastSrc = scheduleSegment(n.bufA, L.tB2, aRightDur, aRightTrimStart, t0, startCursor, lastSrc);
          }
        }
        if (!lastSrc) { stop(); return; }
        isPlaying = true;
        n.playhead = startCursor;
        pBtn.textContent = "⏹ Stop";
        pBtn.style.background = "#dc2626";
        const totalAnimDur = L.contentEnd - startCursor;
        const tick = () => {
          if (!isPlaying) return;
          const el = actx.currentTime - t0;
          if (el <= totalAnimDur) {
            n.playhead = startCursor + el;
            draw();
            raf = requestAnimationFrame(tick);
          }
        };
        raf = requestAnimationFrame(tick);
        lastSrc.onended = () => { if (isPlaying) stop(); };
      };
      const togglePlayback = () => {
        if (isPlaying || n.wasPlayingOnDrag) stop();
        else startPlayback();
      };
      n.togglePlayback = togglePlayback;
      const pBtn = mkBtn("▶ Play", "#2563eb", togglePlayback);
      row.append(resetBtn, pBtn);
      box.appendChild(row);
      const dw = n.addDOMWidget("inpaint_ui", "custom", box, { serialize: false });
      dw.computeSize = function () { return new Array(540, 265); };
      const ctx = cv.getContext("2d");
      const TOP_RULER_H = 22;
      const BOT_RULER_H = 22;
      const syncCanvasResolution = () => {
        const w = canvasWrap.clientWidth;
        const h = canvasWrap.clientHeight;
        if (w < 10 || h < 10) return false;
        const graphScale = (app.canvas && app.canvas.ds && app.canvas.ds.scale) ? app.canvas.ds.scale : 1.0;
        const effectiveDpr = Math.min(4.0, Math.max(1.5, (window.devicePixelRatio || 1) * Math.max(1.0, graphScale)));
        logicalW = w;
        logicalH = h;
        const targetW = Math.round(logicalW * effectiveDpr);
        const targetH = Math.round(logicalH * effectiveDpr);
        if (cv.width !== targetW || cv.height !== targetH || Math.abs(lastAppliedScale - effectiveDpr) > 0.05) {
          cv.width = targetW;
          cv.height = targetH;
          lastAppliedScale = effectiveDpr;
          ctx.setTransform(effectiveDpr, 0, 0, effectiveDpr, 0, 0);
          return true;
        }
        return false;
      };
      const resizeObs = new ResizeObserver(() => {
        if (syncCanvasResolution()) draw();
      });
      resizeObs.observe(canvasWrap);
      const origOnDrawForeground = n.onDrawForeground;
      n.onDrawForeground = function () {
        if (origOnDrawForeground) origOnDrawForeground.apply(this, arguments);
        if (syncCanvasResolution()) draw();
      };
      const getViewWindow = () => {
        const T = tot();
        const viewDur = T / n.zoom;
        const maxOffset = Math.max(0, T - viewDur);
        const viewStart = n.scrollRatio * maxOffset;
        return { T, viewStart, viewDur, viewEnd: viewStart + viewDur };
      };
      const timeToX = (t, W, viewStart, viewDur) => ((t - viewStart) / viewDur) * W;
      const crispX = x => Math.round(x) + 0.5;
      const crispY = y => Math.round(y) + 0.5;
      const hatch = (x, y, w, h, lbl) => {
        if (w <= 1) return;
        ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
        ctx.fillStyle = "#181b22"; ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = "#262b36"; ctx.lineWidth = 2;
        for (let i = -h; i < w + h; i += 10) {
          ctx.beginPath(); ctx.moveTo(x + i, y); ctx.lineTo(x + i - h, y + h); ctx.stroke();
        }
        if (w > 40) {
          ctx.fillStyle = "#64748b"; ctx.font = "bold 10px Inter, system-ui, sans-serif"; ctx.textAlign = "center";
          ctx.fillText(lbl, Math.round(x + w / 2), Math.round(y + h / 2 + 4));
        }
        ctx.restore();
      };
      const drawWaveSegment = (peaks, startRatio, endRatio, x1, x2, wy, wh, color, bgFill) => {
        const segW = x2 - x1;
        if (segW <= 1) return;
        ctx.fillStyle = bgFill;
        ctx.fillRect(x1, wy, segW, wh);
        if (peaks.length > 0) {
          ctx.fillStyle = color;
          const idxStart = Math.floor(startRatio * peaks.length);
          const idxEnd = Math.max(idxStart + 1, Math.ceil(endRatio * peaks.length));
          const count = idxEnd - idxStart;
          const bw = segW / count;
          const my = wy + wh / 2;
          for (let i = 0; i < count; i++) {
            const p = peaks.at(Math.min(peaks.length - 1, idxStart + i)) || 0.03;
            const hb = Math.max(0.03, p) * (wh * 0.44);
            ctx.fillRect(x1 + i * bw, my - hb, Math.max(1.0, bw - 0.35), hb * 2);
          }
        }
      };
      const drawTrackBadge = (x1, x2, by, borderColor, text, isDraggableHandle = false) => {
        const segW = x2 - x1;
        if (segW < 18) return null;
        ctx.save();
        ctx.font = "bold 10px Inter, system-ui, sans-serif";
        const bh = isDraggableHandle ? 22 : 18;
        const handleW = isDraggableHandle ? 26 : 0;
        const gap = isDraggableHandle ? 4 : 0;
        let bx = Math.round(Math.max(4, Math.min(logicalW - 32, x1 + 5)));
        let handleRect = null;
        if (isDraggableHandle) {
          handleRect = { x: bx, y: by, w: handleW, h: bh };
          ctx.fillStyle = "#059669";
          ctx.fillRect(bx, by, handleW, bh);
          ctx.strokeStyle = "#6ee7b7";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(bx + 0.5, by + 0.5, handleW - 1, bh - 1);
          const cx = Math.round(bx + handleW / 2);
          const cy = Math.round(by + bh / 2);
          ctx.strokeStyle = "#ffffff";
          ctx.fillStyle = "#ffffff";
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(cx - 7, cy);
          ctx.lineTo(cx + 7, cy);
          ctx.moveTo(cx, cy - 6);
          ctx.lineTo(cx, cy + 6);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(cx - 8, cy); ctx.lineTo(cx - 4, cy - 3); ctx.lineTo(cx - 4, cy + 3);
          ctx.moveTo(cx + 8, cy); ctx.lineTo(cx + 4, cy - 3); ctx.lineTo(cx + 4, cy + 3);
          ctx.fill();
          bx += handleW + gap;
        }
        const availW = Math.max(0, Math.min(segW - handleW - gap - 4, logicalW - bx - 4));
        if (availW >= 22) {
          const displayText = availW < 62 ? "B" : text;
          const textW = ctx.measureText(displayText).width;
          const padX = 6;
          const badgeW = Math.round(Math.min(availW, textW + padX * 2));
          const textBarH = 18;
          const textBarY = by + Math.round((bh - textBarH) / 2);
          ctx.beginPath();
          ctx.rect(bx, textBarY, badgeW, textBarH);
          ctx.clip();
          ctx.fillStyle = "rgba(15, 17, 21, 0.92)";
          ctx.fillRect(bx, textBarY, badgeW, textBarH);
          ctx.strokeStyle = borderColor;
          ctx.lineWidth = 1;
          ctx.strokeRect(bx + 0.5, textBarY + 0.5, badgeW - 1, textBarH - 1);
          ctx.fillStyle = "#f8fafc";
          ctx.textAlign = "left";
          ctx.fillText(displayText, bx + padX, textBarY + 13);
        }
        ctx.restore();
        return handleRect;
      };
      const drawBottomTriHandle = (x, waveBottom, dir, color) => {
        const cx = crispX(x);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(cx, TOP_RULER_H); ctx.lineTo(cx, waveBottom); ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(Math.round(x), waveBottom - 22);
        ctx.lineTo(Math.round(x) + dir * 12, waveBottom - 11);
        ctx.lineTo(Math.round(x), waveBottom);
        ctx.closePath();
        ctx.fill();
      };
      const drawTopTriHandle = (x, wy, waveBottom, dir, color) => {
        const cx = crispX(x);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(cx, wy); ctx.lineTo(cx, waveBottom); ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(Math.round(x), wy);
        ctx.lineTo(Math.round(x) + dir * 12, wy + 11);
        ctx.lineTo(Math.round(x), wy + 22);
        ctx.closePath();
        ctx.fill();
      };
      const drawInpaintRegion = (startSec, endSec, W, H, wy, wh, waveBottom, viewStart, viewDur, colors, labelText) => {
        const rx1 = timeToX(startSec, W, viewStart, viewDur);
        const rx2 = timeToX(endSec, W, viewStart, viewDur);
        const rw = rx2 - rx1;
        if (rw < 0) return;
        ctx.fillStyle = colors.waveFill;
        ctx.fillRect(rx1, wy, rw, wh);
        ctx.fillStyle = colors.rulerFill;
        ctx.fillRect(rx1, waveBottom, rw, BOT_RULER_H);
        ctx.fillStyle = colors.headerBg;
        ctx.fillRect(rx1, wy, rw, 15);
        ctx.font = "bold 9px Inter, system-ui, sans-serif";
        const textWidth = ctx.measureText(labelText).width;
        if (rw >= textWidth + 8) {
          ctx.fillStyle = colors.headerText;
          ctx.textAlign = "center";
          ctx.fillText(labelText, Math.round(rx1 + rw / 2), wy + 11);
        }
        ctx.strokeStyle = colors.stroke;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(crispX(rx1), wy); ctx.lineTo(crispX(rx1), H);
        ctx.moveTo(crispX(rx2), wy); ctx.lineTo(crispX(rx2), H);
        ctx.stroke();
        const earH = Math.round(BOT_RULER_H / 2);
        const earTipY = H - earH;
        const earShoulderY = H - Math.round(earH * 0.6);
        const earHalfW = 4;
        new Array(rx1, rx2).forEach(hx => {
          const rhx = Math.round(hx);
          ctx.fillStyle = colors.stroke;
          ctx.beginPath();
          ctx.moveTo(rhx, earTipY);
          ctx.lineTo(rhx + earHalfW, earShoulderY);
          ctx.lineTo(rhx + earHalfW, H);
          ctx.lineTo(rhx - earHalfW, H);
          ctx.lineTo(rhx - earHalfW, earShoulderY);
          ctx.closePath();
          ctx.fill();
        });
      };
      function draw() {
        syncCanvasResolution();
        const W = logicalW, H = logicalH;
        const wy = TOP_RULER_H;
        const waveBottom = H - BOT_RULER_H;
        const wh = waveBottom - wy;
        if (W < 10 || wh < 20) return;
        const L = getLayout();
        const { T, viewStart, viewDur, viewEnd } = getViewWindow();
        const barSec = getBarSec();
        n.cursorTime = Math.max(0, Math.min(T, n.cursorTime));
        const trimAS = trimAStartW ? trimAStartW.value : 0;
        const trimAE = trimAEndW ? trimAEndW.value : 0;
        const trimBS = trimBStartW ? trimBStartW.value : 0;
        const trimBE = trimBEndW ? trimBEndW.value : 0;
        const hasReg2 = Boolean(en2W && en2W.value);
        zB.textContent = "Inpaint 1: " + sW.value.toFixed(2) + "s-" + eW.value.toFixed(2) + "s";
        if (hasReg2) {
          z2B.style.display = "inline";
          z2B.textContent = "Inpaint 2: " + s2W.value.toFixed(2) + "s-" + e2W.value.toFixed(2) + "s";
        } else {
          z2B.style.display = "none";
        }
        cB.textContent = "Cursor: " + n.cursorTime.toFixed(2) + "s";
        pTimeB.textContent = n.playhead !== null ? ("Play: " + n.playhead.toFixed(2) + "s") : "Play: --.--s";
        tB.textContent = "Total: " + T.toFixed(2) + "s (" + (T / barSec).toFixed(1) + " bars)";
        ctx.clearRect(0, 0, W, H);

        // 1. ВЕРХНЯЯ ШКАЛА: ТАКТЫ (адаптивное прореживание по ширине в пикселях)
        ctx.fillStyle = "#1e222b";
        ctx.fillRect(0, 0, W, TOP_RULER_H);
        ctx.strokeStyle = "#334155";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, crispY(TOP_RULER_H)); ctx.lineTo(W, crispY(TOP_RULER_H)); ctx.stroke();

        if (barSec > 0.1) {
          const beatSec = barSec / 4.0;
          const minPxPerBarLabel = 58;
          const maxBarLabels = Math.max(2, Math.floor(W / minPxPerBarLabel));
          const visibleBars = viewDur / barSec;
          const rawBarStep = visibleBars / maxBarLabels;
          const barSteps = new Array(1, 2, 4, 5, 10, 20, 25, 50, 100, 200);
          const barLabelStep = barSteps.find(s => s >= rawBarStep) || (Math.ceil(rawBarStep / 100) * 100);

          const gridStep = visibleBars <= 8 ? beatSec : barSec;
          const firstGrid = Math.floor(viewStart / gridStep) * gridStep;

          for (let gt = firstGrid; gt <= viewEnd; gt += gridStep) {
            if (gt < 0) continue;
            const gx = timeToX(gt, W, viewStart, viewDur);
            const cgx = crispX(gx);
            const barIdx = Math.round(gt / barSec);
            const isFullBar = Math.abs(barIdx * barSec - gt) < 0.005;
            const barNum = barIdx + 1;
            const isLabeledBar = isFullBar && (barLabelStep === 1 || barNum === 1 || barNum % barLabelStep === 0);

            ctx.strokeStyle = isLabeledBar ? "#cbd5e1" : (isFullBar ? "#64748b" : "#334155");
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(cgx, isLabeledBar ? TOP_RULER_H - 9 : (isFullBar ? TOP_RULER_H - 6 : TOP_RULER_H - 3));
            ctx.lineTo(cgx, TOP_RULER_H);
            ctx.stroke();

            if (isLabeledBar && gx >= 0 && gx < W - 34) {
              ctx.fillStyle = "#cbd5e1";
              ctx.font = "bold 10px Inter, system-ui, sans-serif";
              ctx.textAlign = "left";
              ctx.fillText("Bar " + barNum, Math.round(gx) + 4, TOP_RULER_H - 6);
            }
          }
        }

        // 2. ЗОНЫ ТИШИНЫ И ВОЛНЫ A / B
        const x0 = timeToX(0, W, viewStart, viewDur);
        const xA1 = timeToX(L.tA1, W, viewStart, viewDur);
        const xA2 = timeToX(L.tA2, W, viewStart, viewDur);
        const xB1 = timeToX(L.tB1, W, viewStart, viewDur);
        const xB2 = timeToX(L.tB2, W, viewStart, viewDur);
        const xContentEnd = timeToX(L.contentEnd, W, viewStart, viewDur);
        const xEnd = timeToX(T, W, viewStart, viewDur);
        hatch(x0, wy, xA1 - x0, wh, "SILENCE " + L.pb.toFixed(1) + "s");
        if (n.peaksA.length > 0) {
          const rA1 = Math.min(1, getTrimAStartSec() / Math.max(0.01, n.durA));
          const rA2 = Math.max(rA1 + 0.001, Math.min(1, (getTrimAStartSec() + L.effA) / Math.max(0.01, n.durA)));
          if (!n.hasB) {
            drawWaveSegment(n.peaksA, rA1, rA2, xA1, xA2, wy, wh, "#38bdf8", "rgba(59,130,246,0.08)");
          } else {
            const visALeftEnd = Math.min(L.tA2, L.tB1);
            if (visALeftEnd > L.tA1) {
              const fracEnd = (visALeftEnd - L.tA1) / Math.max(0.001, L.effA);
              drawWaveSegment(n.peaksA, rA1, rA1 + (rA2 - rA1) * fracEnd, xA1, Math.min(xA2, xB1), wy, wh, "#38bdf8", "rgba(59,130,246,0.08)");
            }
            const ovStart = Math.max(L.tA1, L.tB1);
            const ovEnd = Math.min(L.tA2, L.tB2);
            if (ovEnd > ovStart) {
              const f1 = (ovStart - L.tA1) / Math.max(0.001, L.effA);
              const f2 = (ovEnd - L.tA1) / Math.max(0.001, L.effA);
              drawWaveSegment(n.peaksA, rA1 + (rA2 - rA1) * f1, rA1 + (rA2 - rA1) * f2, Math.max(xA1, xB1), Math.min(xA2, xB2), wy, wh, "rgba(56, 189, 248, 0.14)", "rgba(0,0,0,0)");
            }
            if (L.tA2 > L.tB2) {
              const fracStart = (L.tB2 - L.tA1) / Math.max(0.001, L.effA);
              drawWaveSegment(n.peaksA, rA1 + (rA2 - rA1) * fracStart, rA2, xB2, xA2, wy, wh, "#38bdf8", "rgba(59,130,246,0.08)");
            }
          }
        } else {
          ctx.fillStyle = "#64748b"; ctx.font = "12px Inter, system-ui, sans-serif"; ctx.textAlign = "center";
          ctx.fillText("Click «🔄 Waves» or run the workflow once", Math.round(W / 2), Math.round(wy + wh / 2 + 4));
        }
        if (n.hasB) {
          if (L.tB1 > L.tA2 + 0.005) {
            const gapBarsVal = +((L.tB1 - L.tA2) / barSec).toFixed(2);
            hatch(xA2, wy, xB1 - xA2, wh, "GAP " + gapBarsVal + " bars");
          }
          const rB1 = Math.min(1, getTrimBStartSec() / Math.max(0.01, n.durB));
          const rB2 = Math.max(rB1 + 0.001, Math.min(1, (getTrimBStartSec() + L.effB) / Math.max(0.01, n.durB)));
          drawWaveSegment(n.peaksB, rB1, rB2, xB1, xB2, wy, wh, "#34d399", "rgba(16,185,129,0.12)");
        }
        hatch(xContentEnd, wy, xEnd - xContentEnd, wh, "SILENCE " + L.pa.toFixed(1) + "s");
        // 3. ВЕРТИКАЛЬНАЯ СЕТКА ТАКТОВ ПО ВОЛНЕ
        if (barSec > 0.1) {
          const beatSec = barSec / 4.0;
          const gridStep = viewDur <= 12 ? beatSec : barSec;
          const firstGrid = Math.floor(viewStart / gridStep) * gridStep;
          for (let gt = firstGrid; gt <= viewEnd; gt += gridStep) {
            if (gt <= 0) continue;
            const gx = crispX(timeToX(gt, W, viewStart, viewDur));
            const isFullBar = Math.abs(Math.round(gt / barSec) * barSec - gt) < 0.005;
            ctx.strokeStyle = isFullBar ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.07)";
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(gx, wy); ctx.lineTo(gx, waveBottom); ctx.stroke();
          }
        }
        // 4. ВИЗУАЛЬНЫЕ РУЧКИ ОБРЕЗКИ: A — СНИЗУ, B — СВЕРХУ
        if (n.peaksA.length > 0) {
          drawBottomTriHandle(xA1, waveBottom, 1, "#0ea5e9");
          drawBottomTriHandle(xA2, waveBottom, -1, "#0ea5e9");
        }
        if (n.hasB) {
          drawTopTriHandle(xB1, wy, waveBottom, 1, "#10b981");
          drawTopTriHandle(xB2, wy, waveBottom, -1, "#10b981");
        }
        // 5. НИЖНЯЯ ШКАЛА: СЕКУНДЫ (адаптивный шаг без наложения)
        ctx.fillStyle = "#181b22";
        ctx.fillRect(0, waveBottom, W, BOT_RULER_H);
        ctx.strokeStyle = "#334155";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, crispY(waveBottom)); ctx.lineTo(W, crispY(waveBottom)); ctx.stroke();

        const minPxPerLabel = 58;
        const maxLabels = Math.max(2, Math.floor(W / minPxPerLabel));
        const rawSecStep = viewDur / maxLabels;
        const niceSecSteps = [0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
        const secStep = niceSecSteps.find(s => s >= rawSecStep) || Math.ceil(rawSecStep / 60) * 60;

        ctx.fillStyle = "#94a3b8";
        ctx.font = "10px Inter, system-ui, sans-serif";
        ctx.textAlign = "left";
        const firstSecTick = Math.floor(viewStart / secStep) * secStep;
        for (let t = firstSecTick; t <= viewEnd; t += secStep) {
          if (t < 0) continue;
          const sx = timeToX(t, W, viewStart, viewDur);
          const csx = crispX(sx);
          ctx.strokeStyle = "#475569";
          ctx.beginPath(); ctx.moveTo(csx, waveBottom); ctx.lineTo(csx, waveBottom + 5); ctx.stroke();
          if (sx >= 0 && sx < W - 28) {
            const label = secStep >= 60
              ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`
              : `${t.toFixed(secStep < 1 ? 1 : 0)}s`;
            ctx.fillText(label, Math.round(sx) + 4, waveBottom + 15);
          }
        }

        // 6. ВЫДЕЛЕННЫЕ РЕГИОНЫ ПЕРЕГЕНЕРАЦИИ
        drawInpaintRegion(
          sW.value, eW.value, W, H, wy, wh, waveBottom, viewStart, viewDur,
          {
            waveFill: "rgba(245,158,11,0.18)",
            rulerFill: "rgba(245,158,11,0.32)",
            headerBg: "rgba(245,158,11,0.9)",
            headerText: "#0f1115",
            stroke: "#fbbf24"
          },
          hasReg2 ? "INPAINT 1" : "INPAINT"
        );
        if (hasReg2) {
          drawInpaintRegion(
            s2W.value, e2W.value, W, H, wy, wh, waveBottom, viewStart, viewDur,
            {
              waveFill: "rgba(217,70,239,0.18)",
              rulerFill: "rgba(217,70,239,0.34)",
              headerBg: "rgba(217,70,239,0.92)",
              headerText: "#ffffff",
              stroke: "#e879f9"
            },
            "INPAINT 2 (Shift)"
          );
        }
        // 7. КОНТРАСТНЫЕ ПЛАШКИ A И B
        if (n.peaksA.length > 0) {
          const trimTagA = (trimAS > 0 || trimAE > 0) ? " | -" + (trimAS + trimAE) + "b" : "";
          const labelA = "A (" + (L.effA / barSec).toFixed(2) + " bars" + trimTagA + ")";
          drawTrackBadge(xA1, xA2, wy + 18, "#38bdf8", labelA, false);
        }
        if (n.hasB) {
          const trimTagB = (trimBS > 0 || trimBE > 0) ? " | -" + (trimBS + trimBE) + "b" : "";
          const offVal = offsetBW ? offsetBW.value : 0;
          const offTag = offVal !== 0 ? " | " + (offVal > 0 ? "+" : "") + offVal + "b" : "";
          const labelB = "B (" + (L.effB / barSec).toFixed(2) + " bars" + trimTagB + offTag + ")";
          n.badgeRectB = drawTrackBadge(xB1, xB2, wy + 39, "#34d399", labelB, true);
        } else {
          n.badgeRectB = null;
        }
        // 8. КРАСНЫЙ КУРСОР СТАРТА ВОСПРОИЗВЕДЕНИЯ
        const cx = timeToX(n.cursorTime, W, viewStart, viewDur);
        const ccx = crispX(cx);
        ctx.strokeStyle = "#ef4444"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(ccx, 0); ctx.lineTo(ccx, H); ctx.stroke();
        ctx.fillStyle = "#ef4444";
        ctx.beginPath();
        ctx.moveTo(Math.round(cx) - 6, 0);
        ctx.lineTo(Math.round(cx) + 6, 0);
        ctx.lineTo(Math.round(cx) + 6, 11);
        ctx.lineTo(Math.round(cx), 18);
        ctx.lineTo(Math.round(cx) - 6, 11);
        ctx.closePath(); ctx.fill();
        // 9. БЕЛАЯ ЛИНИЯ АКТИВНОГО ВОСПРОИЗВЕДЕНИЯ + плашка с текущими секундами
        if (n.playhead !== null) {
          const rawPx = timeToX(n.playhead, W, viewStart, viewDur);
          const px = crispX(rawPx);
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
          const timeLabel = n.playhead.toFixed(2) + "s";
          ctx.save();
          ctx.font = "bold 10px monospace";
          const templateStr = T >= 100 ? "000.00s" : "00.00s";
          const badgeW = Math.round(ctx.measureText(templateStr).width + 8);
          const badgeH = 15;
          const bx = (rawPx + badgeW + 6 > W) ? Math.round(rawPx - badgeW - 3) : Math.round(rawPx + 3);
          const by = 3;
          ctx.fillStyle = "rgba(15, 17, 21, 0.92)";
          ctx.fillRect(bx, by, badgeW, badgeH);
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1;
          ctx.strokeRect(bx + 0.5, by + 0.5, badgeW - 1, badgeH - 1);
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.fillText(timeLabel, bx + Math.round(badgeW / 2), by + 11);
          ctx.restore();
        }
      }
      const getCoords = (e, clampToCanvas = true) => {
        const r = cv.getBoundingClientRect();
        const { viewStart, viewDur } = getViewWindow();
        let xRatio = (e.clientX - r.left) / Math.max(1, r.width);
        if (clampToCanvas) xRatio = Math.max(0, Math.min(1, xRatio));
        const yLogical = ((e.clientY - r.top) / Math.max(1, r.height)) * logicalH;
        const xLogical = xRatio * logicalW;
        return { t: viewStart + xRatio * viewDur, x: xLogical, y: yLogical, viewDur, xRatio };
      };
      const hitTestMoveB = (x, y) => {
        if (!n.hasB || !n.badgeRectB) return false;
        const b = n.badgeRectB;
        return x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4;
      };
      const hitTestTrimHandles = (x, y) => {
        const wy = TOP_RULER_H;
        const waveBottom = logicalH - BOT_RULER_H;
        const W = logicalW;
        const { viewStart, viewDur } = getViewWindow();
        const L = getLayout();
        if (n.hasB && y >= wy - 2 && y <= wy + 25) {
          const xB1 = timeToX(L.tB1, W, viewStart, viewDur);
          const xB2 = timeToX(L.tB2, W, viewStart, viewDur);
          if (x >= xB1 - 6 && x <= xB1 + 16) return "trimBStart";
          if (x >= xB2 - 16 && x <= xB2 + 6) return "trimBEnd";
        }
        if (n.peaksA.length > 0 && y >= waveBottom - 25 && y <= waveBottom + 2) {
          const xA1 = timeToX(L.tA1, W, viewStart, viewDur);
          const xA2 = timeToX(L.tA2, W, viewStart, viewDur);
          if (x >= xA1 - 6 && x <= xA1 + 16) return "trimAStart";
          if (x >= xA2 - 16 && x <= xA2 + 6) return "trimAEnd";
        }
        return null;
      };
      cv.addEventListener("wheel", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const { xRatio, t: mouseTime } = getCoords(e, true);
        const T = tot();
        const zoomFactor = e.deltaY < 0 ? 1.25 : 1 / 1.25;
        const newZoom = Math.max(1.0, Math.min(20.0, +(n.zoom * zoomFactor).toFixed(3)));
        if (newZoom !== n.zoom) {
          n.zoom = newZoom;
          const newViewDur = T / n.zoom;
          const newMaxOffset = Math.max(0, T - newViewDur);
          if (newMaxOffset > 0) {
            const newViewStart = mouseTime - xRatio * newViewDur;
            n.scrollRatio = Math.max(0, Math.min(1, newViewStart / newMaxOffset));
          } else {
            n.scrollRatio = 0;
          }
          clampScroll();
          draw();
        }
      }, { passive: false });
      cv.addEventListener("auxclick", (e) => {
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
        }
      });
      let lastMouseEvent = null;
      const updateHoverCursor = (e, altPressed, shiftPressed) => {
        if (!e || n.isDragging) return;
        const r = cv.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
        const { t, x, y, viewDur } = getCoords(e, true);
        const tol = viewDur * 0.025;
        const waveBottom = logicalH - BOT_RULER_H;
        const L = getLayout();
        if (hitTestTrimHandles(x, y)) {
          cv.style.cursor = "col-resize";
        } else if (hitTestMoveB(x, y) || (altPressed && n.hasB && t >= L.tB1 && t <= L.tB2)) {
          cv.style.cursor = "grab";
        } else if (y >= waveBottom) {
          const useReg2 = shiftPressed && en2W && en2W.value;
          const targetS = useReg2 ? s2W.value : sW.value;
          const targetE = useReg2 ? e2W.value : eW.value;
          if (Math.abs(t - targetS) < tol || Math.abs(t - targetE) < tol) {
            cv.style.cursor = "ew-resize";
          } else if (t > targetS && t < targetE) {
            cv.style.cursor = "grab";
          } else {
            cv.style.cursor = "crosshair";
          }
        } else {
          cv.style.cursor = "pointer";
        }
      };
      cv.addEventListener("mousemove", e => {
        lastMouseEvent = e;
        updateHoverCursor(e, e.altKey, e.shiftKey);
      });
      cv.addEventListener("mouseleave", () => {
        lastMouseEvent = null;
      });
      window.addEventListener("keydown", e => {
        if (e.key === "Alt" || e.key === "Shift") {
          if (lastMouseEvent) {
            e.preventDefault();
            updateHoverCursor(lastMouseEvent, e.altKey, e.shiftKey);
          }
        }
      });
      window.addEventListener("keyup", e => {
        if (e.key === "Alt" || e.key === "Shift") {
          if (lastMouseEvent) {
            updateHoverCursor(lastMouseEvent, e.altKey, e.shiftKey);
          }
        }
      });
      cv.addEventListener("mousedown", e => {
        window._activeAudioInpaintNode = n;
        window._activeAudioNode = null;
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          if (n.zoom > 1.0) {
            const { xRatio } = getCoords(e, false);
            n.isDragging = "pan";
            n.panStartXRatio = xRatio;
            n.panStartScrollRatio = n.scrollRatio;
            cv.style.cursor = "grabbing";
            document.body.style.cursor = "grabbing";
          }
          return;
        }
        if (e.button !== 0) return;
        e.preventDefault();
        const { t, x, y, viewDur, xRatio } = getCoords(e, true);
        const tol = viewDur * 0.025;
        const waveBottom = logicalH - BOT_RULER_H;
        const trimHit = hitTestTrimHandles(x, y);
        const L = getLayout();
        if (trimHit) {
          n.isDragging = trimHit;
          n.dragStartRatio = xRatio;
          n.dragFixedViewDur = viewDur;
          if (trimHit === "trimAStart") n.dragStartTrimBars = trimAStartW.value;
          else if (trimHit === "trimAEnd") n.dragStartTrimBars = trimAEndW.value;
          else if (trimHit === "trimBStart") n.dragStartTrimBars = trimBStartW.value;
          else if (trimHit === "trimBEnd") n.dragStartTrimBars = trimBEndW.value;
          document.body.style.cursor = "col-resize";
        } else if (hitTestMoveB(x, y) || (e.altKey && n.hasB && t >= L.tB1 && t <= L.tB2)) {
          n.isDragging = "moveB";
          n.dragStartRatio = xRatio;
          n.dragFixedViewDur = viewDur;
          n.dragStartOffsetBars = offsetBW ? offsetBW.value : 0;
          cv.style.cursor = "grabbing";
          document.body.style.cursor = "grabbing";
        } else if (y >= waveBottom) {
          const useReg2 = e.shiftKey && en2W && en2W.value;
          const swTarget = useReg2 ? s2W : sW;
          const ewTarget = useReg2 ? e2W : eW;
          const prefix = useReg2 ? "reg2_" : "reg1_";
          if (Math.abs(t - swTarget.value) < tol) {
            n.isDragging = prefix + "start";
          } else if (Math.abs(t - ewTarget.value) < tol) {
            n.isDragging = prefix + "end";
          } else if (t > swTarget.value && t < ewTarget.value) {
            n.isDragging = prefix + "move";
            n.dragOffset = t - swTarget.value;
            n.dragSpan = ewTarget.value - swTarget.value;
            cv.style.cursor = "grabbing";
          } else {
            n.isDragging = prefix + "new";
            n.dragAnchor = t;
            swTarget.value = +t.toFixed(2);
            ewTarget.value = +t.toFixed(2);
          }
        } else {
          n.isDragging = "cursor";
          n.cursorTime = +t.toFixed(2);
          n.wasPlayingOnDrag = isPlaying;
          if (n.wasPlayingOnDrag) {
            clearSources();
            isPlaying = false;
            n.playhead = n.cursorTime;
          }
        }
        draw();
      });
      window.addEventListener("mousemove", e => {
        if (!n.isDragging) return;
        const T = tot();
        const barSec = getBarSec();
        if (n.isDragging === "pan") {
          const { xRatio, viewDur } = getCoords(e, false);
          const maxOffset = Math.max(0, T - viewDur);
          if (maxOffset > 0) {
            const deltaTime = (xRatio - n.panStartXRatio) * viewDur;
            const deltaRatio = deltaTime / maxOffset;
            n.scrollRatio = Math.max(0, Math.min(1, n.panStartScrollRatio - deltaRatio));
            clampScroll();
            draw();
          }
          return;
        }
        if (n.isDragging === "moveB") {
          const { xRatio } = getCoords(e, false);
          const deltaSec = (xRatio - n.dragStartRatio) * n.dragFixedViewDur;
          let newOffsetBars = n.dragStartOffsetBars + (deltaSec / barSec);
          if (n.snapBeats) newOffsetBars = Math.round(newOffsetBars * 4) / 4;
          const minOffsetBars = -(getEffA() / barSec);
          offsetBW.value = +Math.max(minOffsetBars, Math.min(128, newOffsetBars)).toFixed(2);
          draw();
          return;
        }
        if (n.isDragging.startsWith("trim")) {
          const { xRatio } = getCoords(e, false);
          const deltaSec = (xRatio - n.dragStartRatio) * n.dragFixedViewDur;
          if (n.isDragging === "trimAStart") {
            let newBars = n.dragStartTrimBars + (deltaSec / barSec);
            if (n.snapBeats) newBars = Math.round(newBars * 4) / 4;
            const maxBars = Math.max(0, (n.durA - getTrimAEndSec() - 0.1) / barSec);
            trimAStartW.value = +Math.max(0, Math.min(maxBars, newBars)).toFixed(2);
          } else if (n.isDragging === "trimAEnd") {
            let newBars = n.dragStartTrimBars - (deltaSec / barSec);
            if (n.snapBeats) newBars = Math.round(newBars * 4) / 4;
            const maxBars = Math.max(0, (n.durA - getTrimAStartSec() - 0.1) / barSec);
            trimAEndW.value = +Math.max(0, Math.min(maxBars, newBars)).toFixed(2);
          } else if (n.isDragging === "trimBStart") {
            let newBars = n.dragStartTrimBars + (deltaSec / barSec);
            if (n.snapBeats) newBars = Math.round(newBars * 4) / 4;
            const maxBars = Math.max(0, (n.durB - getTrimBEndSec() - 0.1) / barSec);
            trimBStartW.value = +Math.max(0, Math.min(maxBars, newBars)).toFixed(2);
          } else if (n.isDragging === "trimBEnd") {
            let newBars = n.dragStartTrimBars - (deltaSec / barSec);
            if (n.snapBeats) newBars = Math.round(newBars * 4) / 4;
            const maxBars = Math.max(0, (n.durB - getTrimBStartSec() - 0.1) / barSec);
            trimBEndW.value = +Math.max(0, Math.min(maxBars, newBars)).toFixed(2);
          }
          draw();
          return;
        }
        const rawT = getCoords(e, true).t;
        const t = +Math.max(0, Math.min(T, rawT)).toFixed(2);
        if (n.isDragging === "cursor") {
          n.cursorTime = t;
          if (n.wasPlayingOnDrag) n.playhead = t;
        } else if (n.isDragging.startsWith("reg1_") || n.isDragging.startsWith("reg2_")) {
          const isR2 = n.isDragging.startsWith("reg2_");
          const swTarget = isR2 ? s2W : sW;
          const ewTarget = isR2 ? e2W : eW;
          const action = n.isDragging.slice(5);
          if (action === "start") {
            swTarget.value = Math.min(t, ewTarget.value);
          } else if (action === "end") {
            ewTarget.value = Math.max(t, swTarget.value);
          } else if (action === "move") {
            const ns = Math.max(0, Math.min(T - n.dragSpan, t - n.dragOffset));
            swTarget.value = +ns.toFixed(2);
            ewTarget.value = +(ns + n.dragSpan).toFixed(2);
          } else if (action === "new") {
            swTarget.value = Math.min(n.dragAnchor, t);
            ewTarget.value = Math.max(n.dragAnchor, t);
          }
        }
        draw();
      });
      window.addEventListener("mouseup", () => {
        if (!n.isDragging) return;
        const finishedMode = n.isDragging;
        n.isDragging = null;
        cv.style.cursor = "pointer";
        document.body.style.cursor = "";
        if (finishedMode === "cursor" && n.wasPlayingOnDrag) {
          n.wasPlayingOnDrag = false;
          startPlayback();
        }
      });
      new Array(bpmW, pbW, paW, trimAStartW, trimAEndW, trimBStartW, trimBEndW, offsetBW, sW, eW, en2W, s2W, e2W).forEach(w => {
        if (w) w.callback = draw;
      });
      n.saveWaveCache = () => {
        if (n.bufA) {
          window._mfInpaintWaveCache = window._mfInpaintWaveCache || new Map();
          window._mfInpaintWaveCache.set(String(n.id), {
            bufA: n.bufA,
            durA: n.durA,
            peaksA: n.peaksA,
            bufB: n.bufB,
            durB: n.durB,
            peaksB: n.peaksB,
            hasB: n.hasB,
          });
        }
      };

      n.loadSourceAudio = async (detail) => {
        try {
          actx = null;
          if (detail.file_a) {
            n.bufA = await fetchAndDecode(api.apiURL("/view?filename=" + encodeURIComponent(detail.file_a) + "&type=temp"));
            n.durA = detail.dur_a || n.bufA.duration;
            n.peaksA = extractPeaks(n.bufA);
          }
          if (detail.file_b) {
            n.bufB = await fetchAndDecode(api.apiURL("/view?filename=" + encodeURIComponent(detail.file_b) + "&type=temp"));
            n.durB = detail.dur_b || n.bufB.duration;
            n.peaksB = extractPeaks(n.bufB);
            n.hasB = true;
          } else {
            n.hasB = false;
          }
          n.saveWaveCache();
          draw();
        } catch (err) {
          console.error(err);
        }
      };

      const restoreInpaintWaves = () => {
        const cached = window._mfInpaintWaveCache && window._mfInpaintWaveCache.get(String(n.id));
        if (cached && cached.bufA) {
          n.bufA = cached.bufA;
          n.durA = cached.durA;
          n.peaksA = cached.peaksA;
          n.bufB = cached.bufB;
          n.durB = cached.durB;
          n.peaksB = cached.peaksB;
          n.hasB = cached.hasB;
          draw();
        } else if (resolveInputSource(0)) {
          syncFromInputs(true);
        }
      };

      const origOnConfigure = n.onConfigure;
      n.onConfigure = function (info) {
        if (origOnConfigure) origOnConfigure.apply(this, arguments);
        setTimeout(restoreInpaintWaves, 60);
      };

      requestAnimationFrame(() => {
        syncCanvasResolution();
        restoreInpaintWaves();
        draw();
      });
    };

    api.addEventListener("audio_inpaint_update", ev => {
      const t = app.graph.getNodeById(Number(ev.detail.node_id));
      if (t && t.loadSourceAudio) t.loadSourceAudio(ev.detail);
    });
  }
});
