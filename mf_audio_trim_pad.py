import os
import av
import torch
import numpy as np
import folder_paths
from server import PromptServer


def _save_preview_flac(filepath, waveform, sample_rate):
    wav = waveform.detach().cpu().float()
    if wav.ndim == 3:
        wav = wav.select(0, 0)
    elif wav.ndim == 1:
        wav = wav.unsqueeze(0)

    channels, _ = wav.shape
    if channels > 2:
        wav = wav.narrow(0, 0, 2)
        channels = 2
    layout = "mono" if channels == 1 else "stereo"

    audio_np = np.clip(wav.numpy(), -1.0, 1.0)
    pcm_s16 = (audio_np * 32767.0).astype(np.int16)

    with av.open(filepath, mode="w", format="flac") as container:
        stream = container.add_stream("flac", rate=sample_rate, layout=layout)
        frame = av.AudioFrame.from_ndarray(pcm_s16, format="s16p", layout=layout)
        frame.sample_rate = sample_rate
        for packet in stream.encode(frame):
            container.mux(packet)
        for packet in stream.encode(None):
            container.mux(packet)


class MultiForgeAudioTrimPad:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "audio": ("AUDIO",),
                "bpm": ("FLOAT", {"default": 120.0, "min": 30.0, "max": 300.0, "step": 0.1}),
                "start_time": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 3600.0, "step": 0.01}),
                "duration": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 3600.0, "step": 0.01}),
                "pad_before": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 600.0, "step": 0.01}),
                "pad_after": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 600.0, "step": 0.01}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("AUDIO", "FLOAT", "FLOAT")
    RETURN_NAMES = ("audio", "total_duration", "original_duration")
    FUNCTION = "process"
    CATEGORY = "MultiForge/Audio"

    def process(self, audio, bpm, start_time, duration, pad_before, pad_after, unique_id=None):
        waveform = audio["waveform"]
        sample_rate = audio["sample_rate"]

        batch_size, channels, total_samples = waveform.shape
        orig_dur = float(total_samples) / float(sample_rate)

        # Отправляем оригинал во временный файл для визуализации в UI ноды
        if unique_id is not None:
            temp_dir = folder_paths.get_temp_directory()
            temp_name = f"mf_trimpad_src_{unique_id}.flac"
            temp_path = os.path.join(temp_dir, temp_name)
            _save_preview_flac(temp_path, waveform, sample_rate)
            PromptServer.instance.send_sync(
                "mf_trim_pad_update",
                {
                    "node_id": str(unique_id),
                    "filename": temp_name,
                    "orig_dur": orig_dur,
                },
            )

        # Расчёт сэмплов обрезки
        start_sample = min(int(round(max(0.0, start_time) * sample_rate)), total_samples)
        if duration <= 0.0:
            end_sample = total_samples
        else:
            end_sample = min(start_sample + int(round(duration * sample_rate)), total_samples)

        if end_sample <= start_sample:
            trimmed = waveform.new_zeros((batch_size, channels, 1))
        else:
            trimmed = waveform.narrow(2, start_sample, end_sample - start_sample)

        # Добавление тишины спереди и сзади
        pad_before_samples = int(round(max(0.0, pad_before) * sample_rate))
        pad_after_samples = int(round(max(0.0, pad_after) * sample_rate))

        parts = []
        if pad_before_samples > 0:
            parts.append(trimmed.new_zeros((batch_size, channels, pad_before_samples)))
        parts.append(trimmed)
        if pad_after_samples > 0:
            parts.append(trimmed.new_zeros((batch_size, channels, pad_after_samples)))

        out_wav = torch.cat(parts, dim=2) if len(parts) > 1 else trimmed
        total_dur = float(out_wav.shape[-1]) / float(sample_rate)

        return ({"waveform": out_wav, "sample_rate": sample_rate}, total_dur, orig_dur)


NODE_CLASS_MAPPINGS = {
    "MultiForge_AudioTrimPad": MultiForgeAudioTrimPad,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "MultiForge_AudioTrimPad": "Audio Trim & Pad",
}
