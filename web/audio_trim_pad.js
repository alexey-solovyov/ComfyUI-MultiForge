import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

if (!window._mfTrimPadSpaceHooked) {
    window._mfTrimPadSpaceHooked = true;
    window.addEventListener("keydown", (e) => {
        if (e.code !== "Space") return;
        const tag = document.activeElement ? document.activeElement.tagName : "";
        const isTextInput = tag === "TEXTAREA" || (tag === "INPUT" && document.activeElement.type !== "range");
        if (isTextInput || (document.activeElement && document.activeElement.isContentEditable)) {
            return;
        }

        const selected = app.canvas && app.canvas.selected_nodes ? Object.values(app.canvas.selected_nodes) : new Array();
        // Если на графе выделена любая аудио-нода с плеером — проверяем, наша ли она
        const selectedAudioNode = selected.find(node => node && node.togglePlayback);
        if (selectedAudioNode) {
            if (selectedAudioNode.comfyClass === "MultiForge_AudioTrimPad") {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                selectedAudioNode.togglePlayback();
            }
            return; // Если выделена другая аудио-нода (Load/Save/Preview/Inpaint) — пропускаем событие дальше к ней
        }

        // Если на графе ничего не выделено — используем последний клик
        if (window._activeTrimPadNode && app.graph.getNodeById(window._activeTrimPadNode.id) && window._activeTrimPadNode.togglePlayback) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            window._activeTrimPadNode.togglePlayback();
        }
    }, true);
}


async function detectBpmFromBuffer(audioBuffer) {
    const sr = audioBuffer.sampleRate;
    const totalLen = audioBuffer.length;
    if (totalLen < sr * 3) return 120.0;

    // Анализируем до 40 секунд из середины трека (пропускаем вступление)
    const analyzeSec = Math.min(40, totalLen / sr);
    const startSample = totalLen > sr * 45 ? Math.floor((totalLen - analyzeSec * sr) * 0.35) : 0;
    const frameCount = Math.floor(analyzeSec * sr);

    // Вырезаем фрагмент и пропускаем через два BiquadFilterNode (бочка <120Hz + снейр ~2.5kHz)
    const offline = new OfflineAudioContext(2, frameCount, sr);
    const sliceBuf = offline.createBuffer(1, frameCount, sr);
    sliceBuf.getChannelData(0).set(audioBuffer.getChannelData(0).subarray(startSample, startSample + frameCount));

    const src = offline.createBufferSource();
    src.buffer = sliceBuf;

    const lowFilter = offline.createBiquadFilter();
    lowFilter.type = "lowpass";
    lowFilter.frequency.value = 120;
    lowFilter.Q.value = 1.2;

    const highFilter = offline.createBiquadFilter();
    highFilter.type = "bandpass";
    highFilter.frequency.value = 2500;
    highFilter.Q.value = 1.0;

    const merger = offline.createChannelMerger(2);
    src.connect(lowFilter);
    src.connect(highFilter);
    lowFilter.connect(merger, 0, 0);
    highFilter.connect(merger, 0, 1);
    merger.connect(offline.destination);

    src.start(0);
    const filtered = await offline.startRendering();

    const chLow = filtered.getChannelData(0);
    const chHigh = filtered.getChannelData(1);

    const hop = Math.max(1, Math.floor(sr / 200)); // 200 Гц (шаг 5 мс)
    const envLen = Math.floor(frameCount / hop);
    const envLow = new Float32Array(envLen);
    const envHigh = new Float32Array(envLen);

    for (let i = 0; i < envLen; i++) {
        let sL = 0, sH = 0;
        const base = i * hop;
        for (let j = 0; j < hop; j++) {
            const vl = chLow[base + j];
            const vh = chHigh[base + j];
            sL += vl * vl;
            sH += vh * vh;
        }
        envLow[i] = Math.sqrt(sL / hop);
        envHigh[i] = Math.sqrt(sH / hop);
    }

    // Логарифмическое сжатие (выравнивает тихие и громкие удары) + положительная производная
    const onset = new Float32Array(envLen);
    for (let i = 1; i < envLen; i++) {
        const dL = Math.max(0, Math.log1p(envLow[i] * 50) - Math.log1p(envLow[i - 1] * 50));
        const dH = Math.max(0, Math.log1p(envHigh[i] * 50) - Math.log1p(envHigh[i - 1] * 50));
        onset[i] = 0.65 * dL + 0.35 * dH;
    }

    const envRate = sr / hop;
    let bestScore = -1;
    let bestBpm = 120.0;

    // Перебор кандидатов BPM с шагом 0.5 и нормализацией по длине окна
    for (let bpmCand = 75; bpmCand <= 170; bpmCand += 0.5) {
        const lag = (60.0 / bpmCand) * envRate;
        const l1 = Math.round(lag);
        const l2 = Math.round(lag * 2);
        const l3 = Math.round(lag * 3);
        const l4 = Math.round(lag * 4);
        if (l4 >= envLen) continue;

        let s1 = 0, s2 = 0, s3 = 0, s4 = 0;
        const limit = envLen - l4;
        for (let i = 0; i < limit; i++) {
            const v = onset[i];
            if (v > 0) {
                s1 += v * onset[i + l1];
                s2 += v * onset[i + l2];
                s3 += v * onset[i + l3];
                s4 += v * onset[i + l4];
            }
        }

        // Нормализуем на число слагаемых и применяем мягкий приоритет к диапазону 95–145 BPM
        const norm = 1.0 / Math.max(1, limit);
        const octaveBias = Math.exp(-0.5 * Math.pow(Math.log2(bpmCand / 122.0) / 0.65, 2));
        const score = (s1 + 0.85 * s2 + 0.5 * s3 + 0.75 * s4) * norm * octaveBias;

        if (score > bestScore) {
            bestScore = score;
            bestBpm = bpmCand;
        }
    }

    return Math.round(bestBpm * 10) / 10;
}



app.registerExtension({
    name: "MultiForge.AudioTrimPad",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "MultiForge_AudioTrimPad") return;

        const origOnNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            if (origOnNodeCreated) origOnNodeCreated.apply(this, arguments);
            const n = this;

            const setFocus = () => {
                window._activeTrimPadNode = n;
                window._activeAudioNode = null;
                window._activeAudioInpaintNode = null;
            };
            setFocus();

            n.peaks = new Array();
            n.audioBuf = null;
            n.origDur = 0.0;
            n.zoom = 1.0;
            n.scrollRatio = 0.0;
            n.snapBeats = false;
            n.isDragging = null;
            n.wasPlayingOnDrag = false;
            n.cursorTime = 0.0;
            n.playhead = null;

            let logicalW = 540;
            let logicalH = 165;
            let lastAppliedScale = 0;

            const getW = name => n.widgets.find(w => w.name === name);
            const bpmW = getW("bpm");
            const startW = getW("start_time");
            const durW = getW("duration");
            const pbW = getW("pad_before");
            const paW = getW("pad_after");

            const box = document.createElement("div");
            box.style.cssText = "display:flex;flex-direction:column;gap:6px;padding:8px;background:#16181d;border:1px solid #2c313c;border-radius:8px;margin-top:4px;font-family:Inter,system-ui,-apple-system,sans-serif;box-sizing:border-box;width:100%;height:100%;overflow:hidden;-webkit-font-smoothing:antialiased";
            box.addEventListener("mousedown", setFocus);

            // Верхняя панель информации и зума
            const bar = document.createElement("div");
            bar.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:11px;background:#1f232b;padding:4px 8px;border-radius:4px;gap:6px;flex-shrink:0;flex-wrap:wrap";

            // В верхней панели:
            const origB = document.createElement("span");
            origB.style.cssText = "color:#82cbe9;font-weight:700;font-variant-numeric:tabular-nums";

            const cutB = document.createElement("span");
            cutB.style.cssText = "color:#88e077;font-weight:700;font-variant-numeric:tabular-nums";


            const pTimeB = document.createElement("span");
            pTimeB.style.cssText = "color:#ffffff;font-weight:700;font-variant-numeric:tabular-nums";

            const totB = document.createElement("span");
            totB.style.cssText = "color:#60a5fa;font-weight:700;font-variant-numeric:tabular-nums";

            const zoomBox = document.createElement("div");
            zoomBox.style.cssText = "display:flex;gap:3px;align-items:center";
            const mkMini = (txt, bg, fn) => {
                const b = document.createElement("button");
                b.textContent = txt;
                b.style.cssText = "padding:2px 6px;background:" + bg + ";color:#e2e8f0;border:1px solid #475569;border-radius:3px;cursor:pointer;font-size:10px;font-weight:700";
                b.onclick = (e) => { e.stopPropagation(); b.blur(); setFocus(); fn(e); };
                return b;
            };

            const snapBtn = mkMini("🧲 Free", "#2c323d", () => {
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

            bar.append(origB, cutB, pTimeB, totB, zoomBox);
            box.appendChild(bar);

            // Область канваса
            const canvasWrap = document.createElement("div");
            canvasWrap.style.cssText = "position:relative;width:100%;flex:1;min-height:80px;background:#0f1115;border-radius:6px;border:1px solid #2a2f3a;overflow:hidden";

            const cv = document.createElement("canvas");
            cv.style.cssText = "width:100%;height:100%;cursor:pointer;display:block";
            canvasWrap.appendChild(cv);
            box.appendChild(canvasWrap);

            // Горизонтальный скролл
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

            // Нижняя панель кнопок
            const row = document.createElement("div");
            row.style.cssText = "display:flex;gap:5px;flex-shrink:0";
            const mkBtn = (txt, bg, fn) => {
                const b = document.createElement("button");
                b.textContent = txt;
                b.style.cssText = "flex:1;padding:5px 4px;background:" + bg + ";color:#f3f4f6;border:1px solid #444;border-radius:5px;cursor:pointer;font-size:11px;font-weight:600";
                b.onclick = (e) => { e.stopPropagation(); b.blur(); setFocus(); fn(e); };
                return b;
            };

            const getBarSec = () => 240.0 / Math.max(30, bpmW ? bpmW.value : 120);

            const getTrimValues = () => {
                const orig = n.origDur > 0 ? n.origDur : 10.0;
                const s = Math.max(0, Math.min(orig, startW ? startW.value : 0));
                const rawDur = durW ? durW.value : 0;
                const effDur = rawDur <= 0 ? Math.max(0.01, orig - s) : Math.max(0.01, Math.min(rawDur, orig - s));
                return { orig, s, e: s + effDur, effDur };
            };

            const getLayout = () => {
                const pb = Math.max(0, pbW ? pbW.value : 0);
                const pa = Math.max(0, paW ? paW.value : 0);
                const { orig, s, e, effDur } = getTrimValues();
                const tWaveStart = pb;
                const tWaveEnd = pb + effDur;
                const T = Math.max(0.1, tWaveEnd + pa);
                return { pb, pa, orig, s, e, effDur, tWaveStart, tWaveEnd, T };
            };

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
                return pk.map(v => v / maxP);
            };

            const fetchAndDecode = async (url) => {
                const res = await fetch(url);
                if (!res.ok) throw new Error("HTTP " + res.status);
                const buf = await res.arrayBuffer();
                const tempCtx = new (window.AudioContext || window.webkitAudioContext)();
                const decoded = await tempCtx.decodeAudioData(buf);
                await tempCtx.close();
                return decoded;
            };
            const resolveInputUrl = () => {
                if (!n.inputs || !n.inputs.length) return null;
                let linkId = n.inputs.at(0).link;
                let srcNode = null;
                while (linkId !== null && linkId !== undefined) {
                    const link = app.graph.links.get ? app.graph.links.get(linkId) : app.graph.links[linkId];
                    if (!link) break;
                    const candidate = app.graph.getNodeById(link.origin_id);
                    if (!candidate) break;
                    if (candidate.type === "Reroute" && candidate.inputs && candidate.inputs.length) {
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
                return api.apiURL("/view?filename=" + encodeURIComponent(filename) + "&subfolder=" + encodeURIComponent(subfolder) + "&type=input");
            };
            window._mfTrimPadCache = window._mfTrimPadCache || new Map();

            const applyDecodedAudio = (decoded, explicitOrigDur = null) => {
                actx = null;
                n.audioBuf = decoded;
                n.origDur = explicitOrigDur || decoded.duration;
                n.peaks = extractPeaks(decoded);
                window._mfTrimPadCache.set(String(n.id), {
                    audioBuf: n.audioBuf,
                    origDur: n.origDur,
                    peaks: n.peaks
                });
                if (durW && durW.value <= 0) {
                    durW.value = +Math.max(0.01, n.origDur - (startW ? startW.value : 0)).toFixed(2);
                }
                draw();
            };

            const loadBtn = mkBtn("🔄 Wave", "#0f766e", async () => {
                const url = resolveInputUrl();
                if (!url) {
                    alert("Connect Load Audio or run the workflow once.");
                    return;
                }
                try {
                    loadBtn.textContent = "⏳...";
                    const decoded = await fetchAndDecode(url);
                    applyDecodedAudio(decoded);
                } catch (err) {
                    console.error("[MultiForge: TrimPad] Wave load error:", err);
                    alert("Couldn't load the wave directly. Run the workflow once.");
                } finally {
                    loadBtn.textContent = "🔄 Wave";
                }
            });
            const autoBpmBtn = mkBtn("🥁 Auto BPM", "#262b36", async () => {
                if (!n.audioBuf) {
                    alert("Load the waveform first (click 🔄 Wave or run the workflow).");
                    return;
                }
                autoBpmBtn.textContent = "⏳...";
                try {
                    const detected = await detectBpmFromBuffer(n.audioBuf);
                    if (bpmW) {
                        bpmW.value = detected;
                        if (bpmW.callback) bpmW.callback(detected);
                    }
                    n.setDirtyCanvas(true, true);
                    if (app.graph) app.graph.setDirtyCanvas(true, true);
                    draw();
                } finally {
                    autoBpmBtn.textContent = "🥁 Auto BPM";
                }
            });

            const resetBtn = mkBtn("↺ Reset Trim", "#262b36", () => {
                if (startW) startW.value = 0;
                if (durW) durW.value = n.origDur > 0 ? +n.origDur.toFixed(2) : 0;
                n.cursorTime = 0;
                n.setDirtyCanvas(true, true);
                if (app.graph) app.graph.setDirtyCanvas(true, true);
                draw();
            });

            // Аудио-движок (проигрывает итог с учётом тишины и обрезки)
            let actx = null, activeSource = null, raf = null, isPlaying = false;
            const clearSource = () => {
                if (activeSource) {
                    activeSource.onended = null;
                    try { activeSource.stop(); } catch (e) { }
                    activeSource = null;
                }
                if (raf) { cancelAnimationFrame(raf); raf = null; }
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
                const L = getLayout();
                if (n.cursorTime >= L.T - 0.01) {
                    n.cursorTime = 0;
                }
                if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
                if (actx.state === "suspended") await actx.resume();
                const t0 = actx.currentTime;
                const startCursor = n.cursorTime;
                const totalRemaining = L.T - startCursor;
                if (totalRemaining <= 0.01) { stop(); return; }
                if (startCursor < L.tWaveEnd) {
                    const delay = Math.max(0, L.tWaveStart - startCursor);
                    const offsetInTrim = Math.max(0, startCursor - L.tWaveStart);
                    const bufOffset = L.s + offsetInTrim;
                    const playDur = Math.min(L.effDur - offsetInTrim, n.audioBuf.duration - bufOffset);
                    if (playDur > 0.01 && bufOffset < n.audioBuf.duration) {
                        const src = actx.createBufferSource();
                        src.buffer = n.audioBuf;
                        src.connect(actx.destination);
                        src.start(t0 + delay, bufOffset, playDur);
                        activeSource = src;
                    }
                }
                isPlaying = true;
                n.playhead = startCursor;
                pBtn.textContent = "⏹ Stop";
                pBtn.style.background = "#dc2626";
                const tick = () => {
                    if (!isPlaying) return;
                    const el = actx.currentTime - t0;
                    if (el <= totalRemaining) {
                        n.playhead = startCursor + el;
                        draw();
                        raf = requestAnimationFrame(tick);
                    } else {
                        stop();
                    }
                };
                raf = requestAnimationFrame(tick);
            };
            const togglePlayback = () => {
                if (isPlaying || n.wasPlayingOnDrag) stop();
                else startPlayback();
            };
            n.togglePlayback = togglePlayback;
            const pBtn = mkBtn("▶ Play", "#2563eb", togglePlayback);
            row.append(loadBtn, autoBpmBtn, resetBtn, pBtn);
            box.appendChild(row);
            const dw = n.addDOMWidget("trim_pad_ui", "custom", box, { serialize: false });
            dw.computeSize = function () { return new Array(540, 245); };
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
            const resizeObs = new ResizeObserver(() => { if (syncCanvasResolution()) draw(); });
            resizeObs.observe(canvasWrap);
            const origOnDrawForeground = n.onDrawForeground;
            n.onDrawForeground = function () {
                if (origOnDrawForeground) origOnDrawForeground.apply(this, arguments);
                if (syncCanvasResolution()) draw();
            };
            const getViewWindow = () => {
                const T = getLayout().T;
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
                if (w > 45) {
                    ctx.fillStyle = "#64748b"; ctx.font = "bold 10px Inter, system-ui, sans-serif"; ctx.textAlign = "center";
                    ctx.fillText(lbl, Math.round(x + w / 2), Math.round(y + h / 2 + 4));
                }
                ctx.restore();
            };
            const drawTrimHandle = (x, wy, waveBottom, dir, color) => {
                const cx = crispX(x);
                ctx.strokeStyle = color;
                ctx.lineWidth = 2;
                ctx.beginPath(); ctx.moveTo(cx, wy); ctx.lineTo(cx, waveBottom); ctx.stroke();
                ctx.fillStyle = color;
                ctx.beginPath();
                ctx.moveTo(Math.round(x), waveBottom - 22);
                ctx.lineTo(Math.round(x) + dir * 12, waveBottom - 11);
                ctx.lineTo(Math.round(x), waveBottom);
                ctx.closePath();
                ctx.fill();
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
                origB.textContent = "Orig: " + (n.origDur > 0 ? n.origDur.toFixed(2) + "s" : "--.--s");
                cutB.textContent = "Cut: " + L.s.toFixed(2) + "s → " + L.e.toFixed(2) + "s (Dur: " + L.effDur.toFixed(2) + "s)";
                pTimeB.textContent = n.playhead !== null ? ("Play: " + n.playhead.toFixed(2) + "s") : ("Cursor: " + n.cursorTime.toFixed(2) + "s");
                totB.textContent = "Total: " + T.toFixed(2) + "s (" + (T / barSec).toFixed(1) + " bars)";
                ctx.clearRect(0, 0, W, H);
                // 1. ВЕРХНЯЯ ШКАЛА: ТАКТЫ (BARS)
                ctx.fillStyle = "#1e222b";
                ctx.fillRect(0, 0, W, TOP_RULER_H);
                ctx.strokeStyle = "#334155";
                ctx.lineWidth = 1;
                ctx.beginPath(); ctx.moveTo(0, crispY(TOP_RULER_H)); ctx.lineTo(W, crispY(TOP_RULER_H)); ctx.stroke();
                if (barSec > 0.1) {
                    const beatSec = barSec / 4.0;
                    const minPxBar = 55;
                    const maxBarLabels = Math.max(2, Math.floor(W / minPxBar));
                    const visibleBars = viewDur / barSec;
                    const rawBarStep = visibleBars / maxBarLabels;
                    const barLabelStep = new Array(1, 2, 4, 5, 10, 20, 50).find(s => s >= rawBarStep) || 50;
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
                        if (isLabeledBar && gx >= 0 && gx < W - 26) {
                            ctx.fillStyle = "#cbd5e1";
                            ctx.font = "bold 10px Inter, system-ui, sans-serif";
                            ctx.textAlign = "left";
                            ctx.fillText("Bar " + barNum, Math.round(gx) + 4, TOP_RULER_H - 6);
                        }
                    }
                }
                // 2. ТИШИНА И ОБРЕЗАННАЯ ВОЛНА
                const x0 = timeToX(0, W, viewStart, viewDur);
                const xW1 = timeToX(L.tWaveStart, W, viewStart, viewDur);
                const xW2 = timeToX(L.tWaveEnd, W, viewStart, viewDur);
                const xEnd = timeToX(T, W, viewStart, viewDur);
                hatch(x0, wy, xW1 - x0, wh, "SILENCE " + L.pb.toFixed(2) + "s");
                const segW = xW2 - xW1;
                if (segW > 1) {
                    ctx.fillStyle = "rgba(59,130,246,0.08)";
                    ctx.fillRect(xW1, wy, segW, wh);
                    if (n.peaks.length > 0) {
                        ctx.fillStyle = "#38bdf8";
                        const r1 = Math.min(1, L.s / Math.max(0.01, L.orig));
                        const r2 = Math.max(r1 + 0.001, Math.min(1, L.e / Math.max(0.01, L.orig)));
                        const idxStart = Math.floor(r1 * n.peaks.length);
                        const idxEnd = Math.max(idxStart + 1, Math.ceil(r2 * n.peaks.length));
                        const count = idxEnd - idxStart;
                        const bw = segW / count;
                        const my = wy + wh / 2;
                        for (let i = 0; i < count; i++) {
                            const p = n.peaks.at(Math.min(n.peaks.length - 1, idxStart + i)) || 0.02;
                            const hb = Math.max(0.02, p) * (wh * 0.44);
                            ctx.fillRect(xW1 + i * bw, my - hb, Math.max(1.0, bw - 0.35), hb * 2);
                        }
                    } else {
                        ctx.fillStyle = "#64748b";
                        ctx.font = "12px Inter, system-ui, sans-serif";
                        ctx.textAlign = "center";
                        ctx.fillText("Click «🔄 Wave» or run the workflow once", Math.round(W / 2), Math.round(wy + wh / 2 + 4));
                    }
                }
                hatch(xW2, wy, xEnd - xW2, wh, "SILENCE " + L.pa.toFixed(2) + "s");
                // 3. ВЕРТИКАЛЬНАЯ СЕТКА ТАКТОВ ПО ВОЛНЕ
                if (barSec > 0.1) {
                    const beatSec = barSec / 4.0;
                    const visibleBars = viewDur / barSec;
                    const gridStep = visibleBars <= 8 ? beatSec : barSec;
                    const firstGrid = Math.floor(viewStart / gridStep) * gridStep;
                    for (let gt = firstGrid; gt <= viewEnd; gt += gridStep) {
                        if (gt <= 0) continue;
                        const gx = crispX(timeToX(gt, W, viewStart, viewDur));
                        const isFullBar = Math.abs(Math.round(gt / barSec) * barSec - gt) < 0.005;
                        ctx.strokeStyle = isFullBar ? "rgba(255, 255, 255, 0.2)" : "rgba(255, 255, 255, 0.06)";
                        ctx.lineWidth = 1;
                        ctx.beginPath(); ctx.moveTo(gx, wy); ctx.lineTo(gx, waveBottom); ctx.stroke();
                    }
                }
                // 4. ХЕНДЛЫ ОБРЕЗКИ СПЕРЕДИ И СЗАДИ (оба зелёные)
                if (n.peaks.length > 0) {
                    drawTrimHandle(xW1, wy, waveBottom, 1, "#88e077");
                    drawTrimHandle(xW2, wy, waveBottom, -1, "#88e077");
                }

                // 5. НИЖНЯЯ ШКАЛА: АДАПТИВНЫЕ СЕКУНДЫ
                ctx.fillStyle = "#181b22";
                ctx.fillRect(0, waveBottom, W, BOT_RULER_H);
                ctx.strokeStyle = "#334155";
                ctx.lineWidth = 1;
                ctx.beginPath(); ctx.moveTo(0, crispY(waveBottom)); ctx.lineTo(W, crispY(waveBottom)); ctx.stroke();
                const minPxPerLabel = 58;
                const maxLabels = Math.max(2, Math.floor(W / minPxPerLabel));
                const rawSecStep = viewDur / maxLabels;
                const niceSecSteps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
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
                            ? (Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0"))
                            : (t.toFixed(secStep < 1 ? 1 : 0) + "s");
                        ctx.fillText(label, Math.round(sx) + 4, waveBottom + 15);
                    }
                }
                // 6. КРАСНЫЙ КУРСОР
                const cx = timeToX(n.cursorTime, W, viewStart, viewDur);
                const ccx = crispX(cx);
                ctx.strokeStyle = "#ef4444"; ctx.lineWidth = 1.5;
                ctx.beginPath(); ctx.moveTo(ccx, 0); ctx.lineTo(ccx, H); ctx.stroke();
                ctx.fillStyle = "#ef4444";
                ctx.beginPath();
                ctx.moveTo(Math.round(cx) - 5, 0);
                ctx.lineTo(Math.round(cx) + 5, 0);
                ctx.lineTo(Math.round(cx) + 5, 9);
                ctx.lineTo(Math.round(cx), 15);
                ctx.lineTo(Math.round(cx) - 5, 9);
                ctx.closePath(); ctx.fill();
                // 7. БЕЛЫЙ КУРСОР ПРОИГРЫВАНИЯ
                if (n.playhead !== null) {
                    const px = crispX(timeToX(n.playhead, W, viewStart, viewDur));
                    ctx.strokeStyle = "#ffffff";
                    ctx.lineWidth = 2;
                    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
                }
            }
            const getCoords = (e, clamp = true) => {
                const r = cv.getBoundingClientRect();
                const { viewStart, viewDur } = getViewWindow();
                let xRatio = (e.clientX - r.left) / Math.max(1, r.width);
                if (clamp) xRatio = Math.max(0, Math.min(1, xRatio));
                const yLogical = ((e.clientY - r.top) / Math.max(1, r.height)) * logicalH;
                return { t: viewStart + xRatio * viewDur, x: xRatio * logicalW, y: yLogical, xRatio, viewDur };
            };
            const hitTestTrim = (x, y) => {
                if (n.peaks.length === 0) return null;
                const wy = TOP_RULER_H;
                const waveBottom = logicalH - BOT_RULER_H;
                if (y < wy || y > waveBottom) return null;
                const { viewStart, viewDur } = getViewWindow();
                const L = getLayout();
                const xW1 = timeToX(L.tWaveStart, logicalW, viewStart, viewDur);
                const xW2 = timeToX(L.tWaveEnd, logicalW, viewStart, viewDur);
                if (x >= xW1 - 8 && x <= xW1 + 16) return "trimStart";
                if (x >= xW2 - 16 && x <= xW2 + 8) return "trimEnd";
                return null;
            };
            cv.addEventListener("wheel", (e) => {
                e.preventDefault();
                e.stopPropagation();
                const { xRatio, t: mouseTime } = getCoords(e, true);
                const T = getLayout().T;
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
            cv.addEventListener("mousemove", (e) => {
                if (n.isDragging) return;
                const { x, y } = getCoords(e, true);
                cv.style.cursor = hitTestTrim(x, y) ? "col-resize" : "pointer";
            });
            cv.addEventListener("mousedown", (e) => {
                setFocus();
                if (e.button === 1) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (n.zoom > 1.0) {
                        const { xRatio } = getCoords(e, false);
                        n.isDragging = "pan";
                        n.panStartXRatio = xRatio;
                        n.panStartScrollRatio = n.scrollRatio;
                        cv.style.cursor = "grabbing";
                    }
                    return;
                }
                if (e.button !== 0) return;
                e.preventDefault();
                const { t, x, y, xRatio, viewDur } = getCoords(e, true);
                const hit = hitTestTrim(x, y);
                const trimVals = getTrimValues();
                if (hit) {
                    n.isDragging = hit;
                    n.dragStartRatio = xRatio;
                    n.dragFixedViewDur = viewDur;
                    n.dragStartS = trimVals.s;
                    n.dragStartE = trimVals.e;
                    document.body.style.cursor = "col-resize";
                } else {
                    n.isDragging = "cursor";
                    n.cursorTime = +t.toFixed(2);
                    n.wasPlayingOnDrag = isPlaying;
                    if (n.wasPlayingOnDrag) {
                        clearSource();
                        isPlaying = false;
                        n.playhead = n.cursorTime;
                    }
                }
                draw();
            });
            window.addEventListener("mousemove", (e) => {
                if (!n.isDragging) return;
                const T = getLayout().T;
                const beatSec = getBarSec() / 4.0;
                const orig = n.origDur > 0 ? n.origDur : 10.0;
                if (n.isDragging === "pan") {
                    const { xRatio, viewDur } = getCoords(e, false);
                    const maxOffset = Math.max(0, T - viewDur);
                    if (maxOffset > 0) {
                        const deltaTime = (xRatio - n.panStartXRatio) * viewDur;
                        n.scrollRatio = Math.max(0, Math.min(1, n.panStartScrollRatio - deltaTime / maxOffset));
                        clampScroll();
                        draw();
                    }
                    return;
                }
                if (n.isDragging === "trimStart") {
                    const { xRatio } = getCoords(e, false);
                    const deltaSec = (xRatio - n.dragStartRatio) * n.dragFixedViewDur;
                    let newS = n.dragStartS + deltaSec;
                    if (n.snapBeats && beatSec > 0.02) {
                        newS = Math.round(newS / beatSec) * beatSec;
                    }
                    newS = Math.max(0, Math.min(n.dragStartE - 0.05, newS));
                    const newDur = Math.max(0.05, n.dragStartE - newS);
                    if (startW) startW.value = +newS.toFixed(2);
                    if (durW) durW.value = +newDur.toFixed(2);
                    draw();
                    return;
                }
                if (n.isDragging === "trimEnd") {
                    const { xRatio } = getCoords(e, false);
                    const deltaSec = (xRatio - n.dragStartRatio) * n.dragFixedViewDur;
                    let newE = n.dragStartE + deltaSec;
                    if (n.snapBeats && beatSec > 0.02) {
                        newE = Math.round(newE / beatSec) * beatSec;
                    }
                    newE = Math.max(n.dragStartS + 0.05, Math.min(orig, newE));
                    const newDur = Math.max(0.05, newE - n.dragStartS);
                    if (durW) durW.value = +newDur.toFixed(2);
                    draw();
                    return;
                }
                if (n.isDragging === "cursor") {
                    n.cursorTime = +Math.max(0, Math.min(T, getCoords(e, true).t)).toFixed(2);
                    if (n.wasPlayingOnDrag) n.playhead = n.cursorTime;
                    draw();
                }
            });
            window.addEventListener("mouseup", () => {
                if (!n.isDragging) return;
                const finished = n.isDragging;
                n.isDragging = null;
                cv.style.cursor = "pointer";
                document.body.style.cursor = "";
                if (finished === "cursor" && n.wasPlayingOnDrag) {
                    n.wasPlayingOnDrag = false;
                    startPlayback();
                }
            });
            new Array(bpmW, startW, durW, pbW, paW).forEach(w => {
                if (w) w.callback = draw;
            });
            n.loadSourceFromServer = async (detail) => {
                try {
                    const url = api.apiURL("/view?filename=" + encodeURIComponent(detail.filename) + "&type=temp");
                    const decoded = await fetchAndDecode(url);
                    applyDecodedAudio(decoded, detail.orig_dur);
                } catch (err) {
                    console.error("[MultiForge: TrimPad] Wave load error:", err);
                }
            };
            const origOnRemoved = n.onRemoved;
            n.onRemoved = function () {
                stop();
                resizeObs.disconnect();
                if (origOnRemoved) origOnRemoved.apply(this, arguments);
            };

            const restoreWaveAfterUndo = () => {
                const cached = window._mfTrimPadCache && window._mfTrimPadCache.get(String(n.id));
                if (cached && cached.audioBuf) {
                    n.audioBuf = cached.audioBuf;
                    n.origDur = cached.origDur;
                    n.peaks = cached.peaks;
                    draw();
                } else if (resolveInputUrl()) {
                    // Если кэша нет, пробуем тихо подгрузить со входа
                    fetchAndDecode(resolveInputUrl())
                        .then(dec => applyDecodedAudio(dec))
                        .catch(() => { });
                }
            };

            const origOnConfigure = n.onConfigure;
            n.onConfigure = function (info) {
                if (origOnConfigure) origOnConfigure.apply(this, arguments);
                setTimeout(restoreWaveAfterUndo, 60);
            };

            requestAnimationFrame(() => {
                syncCanvasResolution();
                restoreWaveAfterUndo();
                draw();
            });

        };
        api.addEventListener("mf_trim_pad_update", (ev) => {
            const target = app.graph.getNodeById(Number(ev.detail.node_id));
            if (target && target.loadSourceFromServer) {
                target.loadSourceFromServer(ev.detail);
            }
        });
    }
});