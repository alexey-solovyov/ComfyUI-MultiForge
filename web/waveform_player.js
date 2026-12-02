import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const WAVEFORM_NODE_CLASSES = new Set([
  "SaveAudioWaveform",
  "MultiForge_LoadAudioWaveform",
  "MultiForge_PreviewAudioWaveform"
]);

if (!window._saveAudioWaveformSpaceHooked) {
  window._saveAudioWaveformSpaceHooked = true;
  window.addEventListener("keydown", (e) => {
    if (e.code !== "Space") return;
    const tag = document.activeElement ? document.activeElement.tagName : "";
    const inputType = document.activeElement ? document.activeElement.type : "";
    if ((tag === "INPUT" && inputType !== "range") || tag === "TEXTAREA" || (document.activeElement && document.activeElement.isContentEditable)) {
      return;
    }

    const selected = app.canvas && app.canvas.selected_nodes ? Object.values(app.canvas.selected_nodes) : new Array();
    let targetNode = selected.find(node => node && node.togglePlayback);

    if (!targetNode && window._activeAudioNode && app.graph.getNodeById(window._activeAudioNode.id)) {
      targetNode = window._activeAudioNode;
    }

    if (targetNode && WAVEFORM_NODE_CLASSES.has(targetNode.comfyClass)) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      targetNode.togglePlayback();
    }
  }, true);
}

app.registerExtension({
  name: "MultiForge.SaveAudioWaveform",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (!WAVEFORM_NODE_CLASSES.has(nodeData.name)) return;

    const isSaveNode = nodeData.name === "SaveAudioWaveform";
    const isLoadNode = nodeData.name === "MultiForge_LoadAudioWaveform";

    const origOnNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      if (origOnNodeCreated) origOnNodeCreated.apply(this, arguments);
      const n = this;
      window._activeAudioNode = n;
      window._activeAudioInpaintNode = null;

      // 1. Управление видимостью quality (только для SaveAudioWaveform)
      if (isSaveNode) {
        const formatWidget = n.widgets ? n.widgets.find(w => w.name === "format") : null;
        const qualityWidget = n.widgets ? n.widgets.find(w => w.name === "quality") : null;
        let lastQualityHidden = null;

        const updateQualityVisibility = (fmt) => {
          if (!qualityWidget) return;
          const shouldHide = fmt === "flac";

          if (shouldHide) {
            qualityWidget.hidden = true;
            qualityWidget.computeSize = () => new Array(0, -4);
          } else {
            qualityWidget.hidden = false;
            delete qualityWidget.computeSize;

            const newValues = fmt === "mp3"
              ? new Array("V0", "128k", "320k")
              : new Array("64k", "96k", "128k", "192k", "320k");

            qualityWidget.options = Object.assign({}, qualityWidget.options, { values: newValues });
            if (!newValues.includes(qualityWidget.value)) {
              qualityWidget.value = fmt === "mp3" ? "V0" : "128k";
            }
          }

          if (lastQualityHidden !== null && lastQualityHidden !== shouldHide && Array.isArray(n.size)) {
            const deltaH = shouldHide ? -24 : 24;
            const minH = n.computeSize().at(1);
            n.setSize(new Array(n.size.at(0), Math.max(minH, n.size.at(1) + deltaH)));
          }
          lastQualityHidden = shouldHide;
          n.setDirtyCanvas(true, true);
        };

        if (formatWidget && qualityWidget) {
          const origFmtCb = formatWidget.callback;
          formatWidget.callback = function (val) {
            if (origFmtCb) origFmtCb.apply(this, arguments);
            updateQualityVisibility(val);
          };
          setTimeout(() => updateQualityVisibility(formatWidget.value), 50);
        }
      }

      // Восстановление сохранённого размера ноды при загрузке воркфлоу
      const origOnConfigure = n.onConfigure;
      n.onConfigure = function (info) {
        if (origOnConfigure) origOnConfigure.apply(this, arguments);
        if (info && Array.isArray(info.size) && info.size.length >= 2) {
          const savedW = info.size.at(0);
          const savedH = info.size.at(1);
          requestAnimationFrame(() => {
            n.setSize(new Array(savedW, savedH));
            n.setDirtyCanvas(true, true);
          });
        }
        if (isLoadNode) {
          setTimeout(() => n.loadFromInputWidget && n.loadFromInputWidget(true), 120);
        }
      };

      // 2. Состояние плеера, зума и панорамирования
      n.peaks = new Array();
      n.audioBuf = null;
      n.dur = 0;
      n.cursorTime = 0.0;
      n.playhead = null;
      n.zoom = 1.0;
      n.scrollRatio = 0.0;
      n.isDragging = null;
      n.wasPlayingOnDrag = false;
      n.panStartXRatio = 0;
      n.panStartScrollRatio = 0;

      let logicalW = 360;
      let logicalH = 115;
      let lastAppliedScale = 0;
      const RH = 20;

      // 3. DOM-структура
      const box = document.createElement("div");
      box.style.cssText = "display:flex;flex-direction:column;gap:5px;padding:6px 8px;background:#16181d;border:1px solid #2c313c;border-radius:8px;margin-top:4px;font-family:Inter,system-ui,-apple-system,sans-serif;box-sizing:border-box;width:100%;height:100%;overflow:hidden;-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision";

      box.addEventListener("mousedown", () => {
        window._activeAudioNode = n;
        window._activeAudioInpaintNode = null;
      });

      const canvasWrap = document.createElement("div");
      canvasWrap.style.cssText = "position:relative;width:100%;flex:1;min-height:60px;background:#0f1115;border-radius:6px;border:1px solid #2a2f3a;overflow:hidden";

      const cv = document.createElement("canvas");
      cv.style.cssText = "width:100%;height:100%;cursor:ew-resize;display:block";
      canvasWrap.appendChild(cv);
      box.appendChild(canvasWrap);

      const scrollInput = document.createElement("input");
      scrollInput.type = "range";
      scrollInput.min = "0";
      scrollInput.max = "1000";
      scrollInput.value = "0";
      scrollInput.style.cssText = "width:100%;height:6px;cursor:pointer;accent-color:#3b82f6;flex-shrink:0";
      scrollInput.oninput = () => {
        n.scrollRatio = Number(scrollInput.value) / 1000;
        draw();
      };
      scrollInput.onchange = () => scrollInput.blur();
      scrollInput.addEventListener("mouseup", () => scrollInput.blur());
      box.appendChild(scrollInput);

      const clampScroll = () => {
        if (n.zoom <= 1.0) n.scrollRatio = 0;
        n.scrollRatio = Math.max(0, Math.min(1, n.scrollRatio));
        scrollInput.value = String(Math.round(n.scrollRatio * 1000));
      };

      const row = document.createElement("div");
      row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;flex-shrink:0";

      const leftBtns = document.createElement("div");
      leftBtns.style.cssText = "display:flex;align-items:center;gap:4px";

      const pBtn = document.createElement("button");
      pBtn.textContent = "▶ Play";
      pBtn.style.cssText = "padding:4px 10px;background:#2563eb;color:#f3f4f6;border:1px solid #444;border-radius:5px;cursor:pointer;font-size:11px;font-weight:600";
      leftBtns.appendChild(pBtn);

      let waveLoadBtn = null;
      if (isLoadNode) {
        const fileInput = document.createElement("input");
        fileInput.type = "file";
        fileInput.accept = "audio/*,video/*,.wav,.mp3,.flac,.ogg,.m4a";
        fileInput.style.display = "none";

        n.uploadAudioFile = async (file) => {
          if (!file) return;
          try {
            uploadBtn.textContent = "⏳...";
            const body = new FormData();
            body.append("file", file);
            const resp = await api.fetchApi("/multiforge/upload_media", {
              method: "POST",
              body,
            });
            if (!resp.ok) throw new Error("Upload failed: " + resp.status);
            const data = await resp.json();
            const uploadedName = data.subfolder ? `${data.subfolder}/${data.name}` : data.name;

            const audioWidget = n.widgets ? n.widgets.find(w => w.name === "audio") : null;
            if (audioWidget) {
              if (audioWidget.options && Array.isArray(audioWidget.options.values)) {
                if (!audioWidget.options.values.includes(uploadedName)) {
                  audioWidget.options.values.push(uploadedName);
                  audioWidget.options.values.sort();
                }
              }
              audioWidget.value = uploadedName;
              if (audioWidget.callback) audioWidget.callback(uploadedName);
            }
          } catch (err) {
            console.error("[MultiForge: Upload] Ошибка загрузки файла:", err);
            alert("Failed to upload file: " + err.message);
          } finally {
            uploadBtn.textContent = "📂 Upload";
            fileInput.value = "";
          }
        };


        fileInput.onchange = () => {
          const file = fileInput.files && fileInput.files.item(0);
          if (file) n.uploadAudioFile(file);
        };
        box.appendChild(fileInput);


        const uploadBtn = document.createElement("button");
        uploadBtn.textContent = "📂 Upload";
        uploadBtn.title = "Upload audio/video file from disk";
        uploadBtn.style.cssText = "padding:4px 8px;background:#334155;color:#f3f4f6;border:1px solid #475569;border-radius:5px;cursor:pointer;font-size:11px;font-weight:600";
        uploadBtn.onclick = (e) => {
          e.stopPropagation();
          uploadBtn.blur();
          window._activeAudioNode = n;
          window._activeAudioInpaintNode = null;
          fileInput.click();
        };
        leftBtns.appendChild(uploadBtn);

        waveLoadBtn = document.createElement("button");
        waveLoadBtn.textContent = "🔄 Wave";
        waveLoadBtn.title = "Load waveform of selected file";
        waveLoadBtn.style.cssText = "padding:4px 8px;background:#0f766e;color:#f3f4f6;border:1px solid #444;border-radius:5px;cursor:pointer;font-size:11px;font-weight:600";
        waveLoadBtn.onclick = (e) => {
          e.stopPropagation();
          waveLoadBtn.blur();
          window._activeAudioNode = n;
          window._activeAudioInpaintNode = null;
          if (n.loadFromInputWidget) n.loadFromInputWidget(false);
        };
        leftBtns.appendChild(waveLoadBtn);
      }


      const timeInfo = document.createElement("span");
      timeInfo.style.cssText = "color:#94a3b8;font-family:Inter,system-ui,-apple-system,monospace;font-size:11px;font-weight:700";
      timeInfo.textContent = "0.00s / 0.00s";

      const zoomBox = document.createElement("div");
      zoomBox.style.cssText = "display:flex;gap:3px;align-items:center";
      const mkMini = (txt, fn) => {
        const b = document.createElement("button");
        b.textContent = txt;
        b.style.cssText = "padding:3px 7px;background:#262b36;color:#e2e8f0;border:1px solid #475569;border-radius:4px;cursor:pointer;font-size:10px;font-weight:700";
        b.onclick = (e) => {
          e.stopPropagation();
          b.blur();
          window._activeAudioNode = n;
          window._activeAudioInpaintNode = null;
          fn();
        };
        return b;
      };

      zoomBox.append(
        mkMini("-", () => {
          n.zoom = Math.max(1.0, +(n.zoom / 1.5).toFixed(2));
          clampScroll();
          draw();
        }),
        mkMini("1x", () => {
          n.zoom = 1.0;
          n.scrollRatio = 0.0;
          clampScroll();
          draw();
        }),
        mkMini("+", () => {
          n.zoom = Math.min(20.0, +(n.zoom * 1.5).toFixed(2));
          clampScroll();
          draw();
        })
      );

      row.append(leftBtns, timeInfo, zoomBox);
      box.appendChild(row);

      const dw = n.addDOMWidget("waveform_player", "custom", box, { serialize: false });
      dw.computeSize = function () { return new Array(360, 188); };

      // 4. Аудио-движок
      let actx = null;
      let activeSource = null;
      let raf = null;
      let isPlaying = false;

      const clearSource = () => {
        if (activeSource) {
          activeSource.onended = null;
          try { activeSource.stop(); } catch (e) { }
          activeSource = null;
        }
        if (raf) {
          cancelAnimationFrame(raf);
          raf = null;
        }
      };

      const stop = () => {
        clearSource();
        isPlaying = false;
        n.playhead = null;
        pBtn.textContent = "▶ Play";
        pBtn.style.background = "#2563eb";
        draw();
      };
      const startPlayback = async () => {
        if (!n.audioBuf) return;
        clearSource();
        if (n.cursorTime >= n.dur - 0.01) {
          n.cursorTime = 0;
        }
        if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
        if (actx.state === "suspended") await actx.resume();
        const t0 = actx.currentTime;
        const startCursor = n.cursorTime;
        const playDur = n.dur - startCursor;
        if (playDur <= 0.01) {
          stop();
          return;
        }
        const src = actx.createBufferSource();
        src.buffer = n.audioBuf;
        src.connect(actx.destination);
        src.start(t0, startCursor, playDur);
        activeSource = src;
        isPlaying = true;
        n.playhead = startCursor;
        pBtn.textContent = "⏹ Stop";
        pBtn.style.background = "#dc2626";
        const tick = () => {
          if (!isPlaying) return;
          const el = actx.currentTime - t0;
          if (el <= playDur) {
            n.playhead = startCursor + el;
            draw();
            raf = requestAnimationFrame(tick);
          }
        };
        raf = requestAnimationFrame(tick);
        src.onended = () => {
          if (isPlaying) stop();
        };
      };
      const togglePlayback = () => {
        if (isPlaying || n.wasPlayingOnDrag) stop();
        else startPlayback();
      };
      n.togglePlayback = togglePlayback;
      pBtn.onclick = (e) => {
        e.stopPropagation();
        pBtn.blur();
        window._activeAudioNode = n;
        window._activeAudioInpaintNode = null;
        togglePlayback();
      };
      // 5. Отрисовка вейвформа
      const ctx = cv.getContext("2d");
      const crispX = x => Math.round(x) + 0.5;
      const crispY = y => Math.round(y) + 0.5;
      const getViewWindow = () => {
        const T = Math.max(0.01, n.dur || 1.0);
        const viewDur = T / n.zoom;
        const maxOffset = Math.max(0, T - viewDur);
        const viewStart = n.scrollRatio * maxOffset;
        return { T, viewStart, viewDur, viewEnd: viewStart + viewDur };
      };
      const timeToX = (t, W, viewStart, viewDur) => ((t - viewStart) / viewDur) * W;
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
      function draw() {
        syncCanvasResolution();
        const W = logicalW;
        const H = logicalH;
        const wy = 0;
        const wh = H - RH;
        if (W < 10 || H < 10) return;
        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = "#0f1115";
        ctx.fillRect(0, wy, W, wh);
        ctx.fillStyle = "#1e222b";
        ctx.fillRect(0, wh, W, RH);
        ctx.strokeStyle = "#334155";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, crispY(wh));
        ctx.lineTo(W, crispY(wh));
        ctx.stroke();
        if (!n.audioBuf || n.peaks.length === 0) {
          ctx.fillStyle = "#64748b";
          ctx.font = "12px Inter, system-ui, sans-serif";
          ctx.textAlign = "center";
          const emptyMsg = isLoadNode
            ? "Select file or click «🔄 Wave»"
            : "No audio (run the workflow)";
          ctx.fillText(emptyMsg, Math.round(W / 2), Math.round(wh / 2 + 4));
          return;
        }
        const { T, viewStart, viewDur, viewEnd } = getViewWindow();
        const activeTime = (isPlaying && n.playhead !== null) ? n.playhead : n.cursorTime;
        timeInfo.textContent = activeTime.toFixed(2) + "s / " + T.toFixed(2) + "s";
        ctx.fillStyle = "#38bdf8";
        const startRatio = viewStart / T;
        const endRatio = viewEnd / T;
        const idxStart = Math.floor(startRatio * n.peaks.length);
        const idxEnd = Math.min(n.peaks.length, Math.max(idxStart + 1, Math.ceil(endRatio * n.peaks.length)));
        const count = idxEnd - idxStart;
        const bw = W / count;
        const my = wy + wh / 2;
        for (let i = 0; i < count; i++) {
          const p = n.peaks.at(idxStart + i) || 0.02;
          const hb = Math.max(0.02, p) * (wh * 0.44);
          ctx.fillRect(i * bw, my - hb, Math.max(1.0, bw - 0.35), hb * 2);
        }
        // Секундная разметка снизу (адаптивный шаг по ширине в пикселях, без наложения текста)
        const minPxPerLabel = 58;
        const maxLabels = Math.max(2, Math.floor(W / minPxPerLabel));
        const rawStep = viewDur / maxLabels;
        const niceSteps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
        const step = niceSteps.find(s => s >= rawStep) || Math.ceil(rawStep / 60) * 60;

        ctx.fillStyle = "#94a3b8";
        ctx.font = "10px Inter, system-ui, sans-serif";
        ctx.textAlign = "left";
        const firstTick = Math.floor(viewStart / step) * step;

        for (let t = firstTick; t <= viewEnd; t += step) {
          if (t < 0) continue;
          const x = timeToX(t, W, viewStart, viewDur);
          const cxTick = crispX(x);
          ctx.strokeStyle = "#475569";
          ctx.beginPath();
          ctx.moveTo(cxTick, wh);
          ctx.lineTo(cxTick, wh + 5);
          ctx.stroke();
          if (x >= 0 && x < W - 28) {
            const label = step >= 60
              ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`
              : `${t.toFixed(step < 1 ? 1 : 0)}s`;
            ctx.fillText(label, Math.round(x) + 4, wh + 15);
          }
        }

        const cx = timeToX(n.cursorTime, W, viewStart, viewDur);
        if (cx >= -10 && cx <= W + 10) {
          const ccx = crispX(cx);
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(ccx, 0);
          ctx.lineTo(ccx, H);
          ctx.stroke();
          ctx.fillStyle = "#ef4444";
          ctx.beginPath();
          ctx.moveTo(Math.round(cx) - 5, 0);
          ctx.lineTo(Math.round(cx) + 5, 0);
          ctx.lineTo(Math.round(cx) + 5, 9);
          ctx.lineTo(Math.round(cx), 15);
          ctx.lineTo(Math.round(cx) - 5, 9);
          ctx.closePath();
          ctx.fill();
        }
        if (n.playhead !== null) {
          const pxRaw = timeToX(n.playhead, W, viewStart, viewDur);
          if (pxRaw >= -5 && pxRaw <= W + 5) {
            const px = crispX(pxRaw);
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(px, 0);
            ctx.lineTo(px, H);
            ctx.stroke();
          }
        }
      }
      // 6. Зум и скраббинг
      const getCoords = (e, clamp = true) => {
        const r = cv.getBoundingClientRect();
        const { viewStart, viewDur } = getViewWindow();
        let xRatio = (e.clientX - r.left) / Math.max(1, r.width);
        if (clamp) xRatio = Math.max(0, Math.min(1, xRatio));
        return { t: viewStart + xRatio * viewDur, xRatio, viewDur };
      };
      cv.addEventListener("wheel", (e) => {
        if (!n.audioBuf) return;
        e.preventDefault();
        e.stopPropagation();
        const { xRatio, t: mouseTime } = getCoords(e, true);
        const T = Math.max(0.01, n.dur);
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
      cv.addEventListener("mousedown", (e) => {
        if (!n.audioBuf) return;
        window._activeAudioNode = n;
        window._activeAudioInpaintNode = null;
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
        e.stopPropagation();
        n.isDragging = "cursor";
        n.cursorTime = +Math.max(0, Math.min(n.dur, getCoords(e, true).t)).toFixed(2);
        n.wasPlayingOnDrag = isPlaying;
        if (n.wasPlayingOnDrag) {
          clearSource();
          isPlaying = false;
          n.playhead = n.cursorTime;
        }
        draw();
      });
      window.addEventListener("mousemove", (e) => {
        if (!n.isDragging || !n.audioBuf) return;
        if (n.isDragging === "pan") {
          const { xRatio, viewDur } = getCoords(e, false);
          const T = Math.max(0.01, n.dur);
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
        if (n.isDragging === "cursor") {
          n.cursorTime = +Math.max(0, Math.min(n.dur, getCoords(e, true).t)).toFixed(2);
          if (n.wasPlayingOnDrag) {
            n.playhead = n.cursorTime;
          }
          draw();
        }
      });
      window.addEventListener("mouseup", () => {
        if (!n.isDragging) return;
        const finishedMode = n.isDragging;
        n.isDragging = null;
        cv.style.cursor = "ew-resize";
        document.body.style.cursor = "";
        if (finishedMode === "cursor" && n.wasPlayingOnDrag) {
          n.wasPlayingOnDrag = false;
          startPlayback();
        }
      });
      // 7. Загрузка аудиопотока
      n.loadSavedAudio = async (audioInfo, silent = false) => {
        try {
          stop();
          if (waveLoadBtn) waveLoadBtn.textContent = "⏳...";
          const params = new URLSearchParams({
            filename: audioInfo.filename,
            subfolder: audioInfo.subfolder || "",
            type: audioInfo.type || "output"
          });
          const url = api.apiURL("/view?" + params.toString());
          const res = await fetch(url);
          if (!res.ok) throw new Error("HTTP " + res.status);
          const buf = await res.arrayBuffer();
          const tempCtx = new (window.AudioContext || window.webkitAudioContext)();
          const decoded = await tempCtx.decodeAudioData(buf);
          await tempCtx.close();
          actx = null;
          n.audioBuf = decoded;
          n.dur = decoded.duration;
          n.cursorTime = Math.max(0, Math.min(n.cursorTime, +(n.dur - 0.01).toFixed(2)));
          const d = decoded.getChannelData(0);
          const S = 2400;
          const B = Math.max(1, Math.floor(d.length / S));
          const pk = new Array();
          let maxP = 0.01;
          for (let i = 0; i < S; i++) {
            let m = 0;
            for (let j = 0; j < B; j++) {
              const val = d.at(i * B + j);
              if (val !== undefined && Math.abs(val) > m) m = Math.abs(val);
            }
            pk.push(m);
            if (m > maxP) maxP = m;
          }
          n.peaks = pk.map(v => v / maxP);
          draw();
        } catch (err) {
          if (!silent) {
            console.error("[MultiForge: WaveformPlayer] Failed to load audio:", err);
          }
        } finally {
          if (waveLoadBtn) waveLoadBtn.textContent = "🔄 Wave";
        }
      };
      // Авто-загрузка и кнопка Wave для LoadAudioWaveform
      if (isLoadNode) {
        n.loadFromInputWidget = async (silent = false) => {
          const audioWidget = n.widgets ? n.widgets.find(w => w.name === "audio") : null;
          if (!audioWidget || !audioWidget.value) return;
          let filename = audioWidget.value;
          let subfolder = "";
          const slashIdx = Math.max(filename.lastIndexOf("/"), filename.lastIndexOf(String.fromCharCode(92)));
          if (slashIdx !== -1) {
            subfolder = filename.substring(0, slashIdx);
            filename = filename.substring(slashIdx + 1);
          }
          await n.loadSavedAudio({ filename, subfolder, type: "input" }, silent);
        };
        const audioWidget = n.widgets ? n.widgets.find(w => w.name === "audio") : null;
        if (audioWidget) {
          const origAudioCb = audioWidget.callback;
          audioWidget.callback = function (val) {
            if (origAudioCb) origAudioCb.apply(this, arguments);
            n.cursorTime = 0;
            n.zoom = 1.0;
            n.scrollRatio = 0.0;
            clampScroll();
            n.loadFromInputWidget(false);
          };
          setTimeout(() => n.loadFromInputWidget(true), 80);
        }
      }
      const origOnRemoved = n.onRemoved;
      n.onRemoved = function () {
        stop();
        resizeObs.disconnect();
        if (origOnRemoved) origOnRemoved.apply(this, arguments);
      };
      requestAnimationFrame(() => { syncCanvasResolution(); draw(); });
    };
    const origOnExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      if (origOnExecuted) origOnExecuted.apply(this, arguments);
      const audioList = message ? (message.audio || (message.ui && message.ui.audio)) : null;
      if (Array.isArray(audioList) && audioList.length > 0 && this.loadSavedAudio) {
        this.loadSavedAudio(audioList.at(0));
      }
    };

    if (isLoadNode) {
      nodeType.prototype.onDragOver = function (e) {
        if (e.dataTransfer && e.dataTransfer.types && e.dataTransfer.types.includes("Files")) {
          return true;
        }
        return false;
      };

      nodeType.prototype.onDragDrop = function (e) {
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          const file = e.dataTransfer.files.item(0);
          if (file && this.uploadAudioFile) {
            this.uploadAudioFile(file);
            return true;
          }
        }
        return false;
      };
    }
  }
});
