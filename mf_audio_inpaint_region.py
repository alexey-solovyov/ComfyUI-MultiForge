import io
import os
import av
import torch
import torchaudio
import numpy as np
import folder_paths
from aiohttp import web
from server import PromptServer


@PromptServer.instance.routes.get("/multiforge/preview_trimmed_audio")
async def multiforge_preview_trimmed_audio(request):
    filename = request.query.get("filename", "")
    subfolder = request.query.get("subfolder", "")
    start_sec = max(0.0, float(request.query.get("start_sec", 0.0)))
    duration_sec = float(request.query.get("duration_sec", 0.0))
    pad_before = max(0.0, float(request.query.get("pad_before", 0.0)))
    pad_after = max(0.0, float(request.query.get("pad_after", 0.0)))

    if not filename:
        return web.Response(status=400, text="Missing filename")

    input_dir = folder_paths.get_input_directory()
    filepath = os.path.normpath(os.path.join(input_dir, subfolder, filename))
    if not filepath.startswith(os.path.normpath(input_dir)) or not os.path.isfile(filepath):
        return web.Response(status=404, text="File not found")

    try:
        with av.open(filepath) as container:
            stream = next((s for s in container.streams if s.type == "audio"), None)
            if stream is None:
                return web.Response(status=400, text="No audio stream")

            sr = stream.rate or 44100
            # Быстрая перемотка к нужной секунде без чтения всего файла
            if start_sec > 0 and stream.time_base:
                seek_ts = int(start_sec / float(stream.time_base))
                container.seek(seek_ts, stream=stream, backward=True, any_frame=False)

            resampler = av.AudioResampler(format="s16p", layout="stereo", rate=sr)
            chunks = []
            collected_samples = 0
            target_end_sec = (start_sec + duration_sec) if duration_sec > 0 else float("inf")
            max_samples = int(round(duration_sec * sr)) if duration_sec > 0 else None

            for frame in container.decode(stream):
                frame_time = float(frame.pts * stream.time_base) if (frame.pts is not None and stream.time_base) else 0.0
                frame_dur = frame.samples / float(frame.rate or sr)

                if frame_time + frame_dur < start_sec:
                    continue
                if frame_time >= target_end_sec:
                    break

                for out_frame in resampler.resample(frame):
                    arr = out_frame.to_ndarray()  # [2, samples] int16
                    # Если кадр зацепил границу start_sec спереди, подрезаем лишнее
                    if frame_time < start_sec and collected_samples == 0:
                        skip = int(round((start_sec - frame_time) * sr))
                        if skip < arr.shape[-1]:
                            arr = arr[:, skip:]
                        else:
                            continue
                    chunks.append(arr)
                    collected_samples += arr.shape[-1]

                if max_samples is not None and collected_samples >= max_samples:
                    break

            if chunks:
                pcm = np.concatenate(chunks, axis=-1)
                if max_samples is not None and pcm.shape[-1] > max_samples:
                    pcm = pcm[:, :max_samples]
            else:
                pcm = np.zeros((2, 1), dtype=np.int16)

            # Добавляем тишину спереди/сзади (если пришло из Audio Trim & Pad)
            parts = []
            if pad_before > 0:
                parts.append(np.zeros((2, int(round(pad_before * sr))), dtype=np.int16))
            parts.append(pcm)
            if pad_after > 0:
                parts.append(np.zeros((2, int(round(pad_after * sr))), dtype=np.int16))
            final_pcm = np.concatenate(parts, axis=-1) if len(parts) > 1 else pcm

            # Кодируем лёгкий FLAC в память
            out_buf = io.BytesIO()
            with av.open(out_buf, mode="w", format="flac") as out_container:
                out_stream = out_container.add_stream("flac", rate=sr, layout="stereo")
                out_frame = av.AudioFrame.from_ndarray(final_pcm, format="s16p", layout="stereo")
                out_frame.sample_rate = sr
                for pkt in out_stream.encode(out_frame):
                    out_container.mux(pkt)
                for pkt in out_stream.encode(None):
                    out_container.mux(pkt)

            return web.Response(body=out_buf.getvalue(), content_type="audio/flac")
    except Exception as e:
        return web.Response(status=500, text=str(e))


SA3_INPAINT_REGION = "SA3_INPAINT_REGION"


class AudioInpaintRegionSelector:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "audio": ("AUDIO",),
                "bpm": ("FLOAT", {"default": 132.0, "min": 30.0, "max": 300.0, "step": 0.5}),
                "pad_before": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 120.0, "step": 0.05}),
                "pad_after": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 120.0, "step": 0.05}),
                "trim_a_start_bars": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 128.0, "step": 0.25}),
                "trim_a_end_bars": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 128.0, "step": 0.25}),
                "trim_b_start_bars": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 128.0, "step": 0.25}),
                "trim_b_end_bars": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 128.0, "step": 0.25}),
                "offset_b_bars": ("FLOAT", {"default": 0.0, "min": -128.0, "max": 128.0, "step": 0.25}),
                "region_start": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 384.0, "step": 0.01}),
                "region_end": ("FLOAT", {"default": 5.0, "min": 0.0, "max": 384.0, "step": 0.01}),
                "enable_region_2": ("BOOLEAN", {"default": False}),
                "region_2_start": ("FLOAT", {"default": 10.0, "min": 0.0, "max": 384.0, "step": 0.01}),
                "region_2_end": ("FLOAT", {"default": 14.0, "min": 0.0, "max": 384.0, "step": 0.01}),
            },
            "optional": {
                "audio_b": ("AUDIO",),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            }
        }

    RETURN_TYPES = ("AUDIO", SA3_INPAINT_REGION, SA3_INPAINT_REGION, "FLOAT")
    RETURN_NAMES = ("padded_audio", "region_1", "region_2", "total_duration")
    FUNCTION = "process"
    CATEGORY = "MultiForge/Audio"

    def process(self, audio, bpm, pad_before, pad_after, trim_a_start_bars, trim_a_end_bars, trim_b_start_bars, trim_b_end_bars, offset_b_bars, region_start, region_end, enable_region_2, region_2_start, region_2_end, audio_b=None, unique_id=None):
        wf_a = audio["waveform"]
        sr_a = audio["sample_rate"]
        batch, channels, samples_a = wf_a.shape

        bar_sec = 240.0 / max(30.0, float(bpm))

        temp_dir = folder_paths.get_temp_directory()
        prev_a = f"inpaint_src_a_{unique_id}.wav"
        torchaudio.save(os.path.join(temp_dir, prev_a), wf_a[0].cpu(), sr_a)
        dur_a_orig = samples_a / sr_a

        start_a = min(samples_a - 1, int(round(trim_a_start_bars * bar_sec * sr_a)))
        end_a = max(start_a + 1, samples_a - int(round(trim_a_end_bars * bar_sec * sr_a)))
        wf_a_trimmed = wf_a[:, :, start_a:end_a]
        len_a = wf_a_trimmed.shape[-1]

        pad_before_samples = int(round(pad_before * sr_a)) if pad_before > 0 else 0
        pad_after_samples = int(round(pad_after * sr_a)) if pad_after > 0 else 0

        prev_b = None
        dur_b_orig = 0.0

        if audio_b is not None:
            wf_b = audio_b["waveform"].to(device=wf_a.device, dtype=wf_a.dtype)
            sr_b = audio_b["sample_rate"]
            if sr_b != sr_a:
                wf_b = torchaudio.functional.resample(wf_b, sr_b, sr_a)
            if wf_b.shape[1] != channels:
                wf_b = wf_b[:, :1, :].repeat(1, channels, 1)
            if wf_b.shape[0] != batch:
                wf_b = wf_b[:1, :, :].repeat(batch, 1, 1)


            samples_b = wf_b.shape[-1]
            prev_b = f"inpaint_src_b_{unique_id}.wav"
            torchaudio.save(os.path.join(temp_dir, prev_b), wf_b[0].cpu(), sr_a)
            dur_b_orig = samples_b / sr_a

            start_b = min(samples_b - 1, int(round(trim_b_start_bars * bar_sec * sr_a)))
            end_b = max(start_b + 1, samples_b - int(round(trim_b_end_bars * bar_sec * sr_a)))
            wf_b_trimmed = wf_b[:, :, start_b:end_b]
            len_b = wf_b_trimmed.shape[-1]

            offset_samples = int(round(offset_b_bars * bar_sec * sr_a))
            b_rel_start = max(0, len_a + offset_samples)
            b_rel_end = b_rel_start + len_b

            content_len = max(len_a, b_rel_end)
            total_samples = pad_before_samples + content_len + pad_after_samples
            out_waveform = torch.zeros((batch, channels, total_samples), dtype=wf_a.dtype, device=wf_a.device)

            a_abs_start = pad_before_samples
            out_waveform[:, :, a_abs_start:a_abs_start + len_a] = wf_a_trimmed

            b_abs_start = pad_before_samples + b_rel_start
            out_waveform[:, :, b_abs_start:b_abs_start + len_b] = wf_b_trimmed
        else:
            total_samples = pad_before_samples + len_a + pad_after_samples
            out_waveform = torch.zeros((batch, channels, total_samples), dtype=wf_a.dtype, device=wf_a.device)
            out_waveform[:, :, pad_before_samples:pad_before_samples + len_a] = wf_a_trimmed

        total_duration = out_waveform.shape[-1] / sr_a

        if unique_id is not None:
            PromptServer.instance.send_sync("audio_inpaint_update", {
                "node_id": unique_id,
                "file_a": prev_a,
                "dur_a": dur_a_orig,
                "file_b": prev_b,
                "dur_b": dur_b_orig
            })

        c_s1 = round(max(0.0, min(float(region_start), total_duration)), 3)
        c_e1 = round(max(c_s1, min(float(region_end), total_duration)), 3)
        reg_1 = (float(c_s1), float(c_e1))

        if enable_region_2:
            c_s2 = round(max(0.0, min(float(region_2_start), total_duration)), 3)
            c_e2 = round(max(c_s2, min(float(region_2_end), total_duration)), 3)
            reg_2 = (float(c_s2), float(c_e2))
        else:
            reg_2 = None

        return (
            {"waveform": out_waveform, "sample_rate": sr_a},
            reg_1,
            reg_2,
            round(total_duration, 3)
        )


class AudioInpaintComposite:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "original_padded": ("AUDIO",),
                "generated_audio": ("AUDIO",),
                "region_1": (SA3_INPAINT_REGION,),
                "crossfade_ms": ("FLOAT", {"default": 45.0, "min": 0.0, "max": 500.0, "step": 5.0}),
            },
            "optional": {
                "region_2": (SA3_INPAINT_REGION,),
            }
        }

    RETURN_TYPES = ("AUDIO",)
    RETURN_NAMES = ("composited_audio",)
    FUNCTION = "composite"
    CATEGORY = "MultiForge/Audio"

    def _apply_region_mask(self, mask, region_tuple, orig_sr, orig_len, fade_samples):
        if region_tuple is None:
            return
        s_sec, e_sec = float(region_tuple[0]), float(region_tuple[1])
        s_idx = max(0, min(int(round(s_sec * orig_sr)), orig_len))
        e_idx = max(s_idx, min(int(round(e_sec * orig_sr)), orig_len))
        if e_idx <= s_idx:
            return

        reg_mask = torch.zeros_like(mask)
        reg_mask[:, :, s_idx:e_idx] = 1.0

        if fade_samples > 0 and s_idx > 0:
            f_start = max(0, s_idx - fade_samples // 2)
            f_end = min(orig_len, s_idx + fade_samples // 2)
            if f_end > f_start:
                ramp_in = torch.linspace(0.0, 1.0, steps=f_end - f_start, dtype=mask.dtype, device=mask.device)
                ramp_in = 0.5 * (1.0 - torch.cos(ramp_in * torch.pi))
                reg_mask[:, :, f_start:f_end] = ramp_in

        if fade_samples > 0 and e_idx < orig_len:
            f_start = max(0, e_idx - fade_samples // 2)
            f_end = min(orig_len, e_idx + fade_samples // 2)
            if f_end > f_start:
                ramp_out = torch.linspace(1.0, 0.0, steps=f_end - f_start, dtype=mask.dtype, device=mask.device)
                ramp_out = 0.5 * (1.0 - torch.cos(ramp_out * torch.pi))
                reg_mask[:, :, f_start:f_end] = torch.minimum(reg_mask[:, :, f_start:f_end], ramp_out)

        mask.copy_(torch.maximum(mask, reg_mask))

    def composite(self, original_padded, generated_audio, region_1, crossfade_ms, region_2=None):
        orig_wf = original_padded["waveform"].clone()
        orig_sr = original_padded["sample_rate"]

        gen_wf = generated_audio["waveform"].to(device=orig_wf.device, dtype=orig_wf.dtype)
        gen_sr = generated_audio["sample_rate"]

        if gen_sr != orig_sr:
            gen_wf = torchaudio.functional.resample(gen_wf, gen_sr, orig_sr)

        batch, channels, orig_len = orig_wf.shape
        if gen_wf.shape[1] != channels:
            gen_wf = gen_wf[:, :1, :].repeat(1, channels, 1)
        if gen_wf.shape[0] != batch:
            gen_wf = gen_wf[:1, :, :].repeat(batch, 1, 1)

        gen_len = gen_wf.shape[-1]
        if gen_len < orig_len:
            pad = torch.zeros((batch, channels, orig_len - gen_len), dtype=orig_wf.dtype, device=orig_wf.device)
            gen_wf = torch.cat([gen_wf, pad], dim=-1)
        elif gen_len > orig_len:
            gen_wf = gen_wf[:, :, :orig_len]

        fade_samples = int(round((crossfade_ms / 1000.0) * orig_sr))
        mask = torch.zeros((1, 1, orig_len), dtype=orig_wf.dtype, device=orig_wf.device)

        self._apply_region_mask(mask, region_1, orig_sr, orig_len, fade_samples)
        self._apply_region_mask(mask, region_2, orig_sr, orig_len, fade_samples)

        result_wf = orig_wf * (1.0 - mask) + gen_wf * mask
        return ({"waveform": result_wf, "sample_rate": orig_sr},)


NODE_CLASS_MAPPINGS = {
    "AudioInpaintRegionSelector": AudioInpaintRegionSelector,
    "AudioInpaintComposite": AudioInpaintComposite
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "AudioInpaintRegionSelector": "SA3 Inpaint / Stitch Region",
    "AudioInpaintComposite": "SA3 Inpaint Composite (Lossless)"
}
