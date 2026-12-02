import os
import hashlib
import av
import torch
import numpy as np
import folder_paths
from aiohttp import web
from server import PromptServer


@PromptServer.instance.routes.post("/multiforge/upload_media")
async def multiforge_upload_media(request):
    reader = await request.multipart()
    field = await reader.next()
    if field is None or field.name != "file":
        return web.json_response({"error": "No file field"}, status=400)

    filename = os.path.basename(field.filename or "uploaded_media")
    if not filename or filename in (".", ".."):
        filename = "uploaded_media"
    input_dir = folder_paths.get_input_directory()
    filepath = os.path.join(input_dir, filename)

    # Потоковая запись на диск без загрузки всего файла в RAM и без лимита 100 МБ
    with open(filepath, "wb") as f:
        while True:
            chunk = await field.read_chunk(1024 * 1024)  # по 1 МБ
            if not chunk:
                break
            f.write(chunk)

    return web.json_response({"name": filename, "subfolder": "", "type": "input"})

def _load_audio_av(filepath):
    with av.open(filepath) as container:
        stream = next((s for s in container.streams if s.type == "audio"), None)
        if stream is None:
            raise ValueError(f"No audio track found in file: {filepath}")

        sample_rate = stream.rate
        chunks = []
        for frame in container.decode(stream):
            sample_rate = frame.sample_rate
            num_channels = len(frame.layout.channels)
            arr = frame.to_ndarray()

            if arr.dtype == np.int16:
                arr = arr.astype(np.float32) / 32768.0
            elif arr.dtype == np.int32:
                arr = arr.astype(np.float32) / 2147483648.0
            elif arr.dtype == np.uint8:
                arr = (arr.astype(np.float32) - 128.0) / 128.0
            else:
                arr = arr.astype(np.float32)

            first_dim = next(iter(arr.shape))
            if arr.ndim == 2 and first_dim == 1 and num_channels > 1:
                arr = arr.reshape(-1, num_channels).T

            chunks.append(arr)

        if not chunks:
            raise ValueError(f"Failed to decode audio: {filepath}")

        audio_np = np.concatenate(chunks, axis=-1)
        waveform = torch.from_numpy(audio_np).float().unsqueeze(0)
        return {"waveform": waveform, "sample_rate": sample_rate}


def _save_flac_av(filepath, waveform, sample_rate):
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


class LoadAudioWaveform:
    @classmethod
    def INPUT_TYPES(cls):
        input_dir = folder_paths.get_input_directory()
        files = folder_paths.filter_files_content_types(os.listdir(input_dir), ["audio", "video"])
        file_list = sorted(files) if files else ["(no audio files in input)"]
        return {
            "required": {
                "audio": (file_list,),
            }
        }

    RETURN_TYPES = ("AUDIO",)
    RETURN_NAMES = ("audio",)
    FUNCTION = "load"
    CATEGORY = "MultiForge/Audio"

    def load(self, audio):
        audio_path = folder_paths.get_annotated_filepath(audio)
        audio_data = _load_audio_av(audio_path)

        subfolder, filename = os.path.split(audio)
        return {
            "ui": {
                "audio": [
                    {
                        "filename": filename,
                        "subfolder": subfolder,
                        "type": "input",
                    }
                ]
            },
            "result": (audio_data,),
        }

    @classmethod
    def IS_CHANGED(cls, audio):
        if not folder_paths.exists_annotated_filepath(audio):
            return ""
        audio_path = folder_paths.get_annotated_filepath(audio)
        m = hashlib.sha256()
        with open(audio_path, "rb") as f:
            m.update(f.read())
        return m.digest().hex()

    @classmethod
    def VALIDATE_INPUTS(cls, audio):
        if not folder_paths.exists_annotated_filepath(audio):
            return f"Invalid audio file: {audio}"
        return True


class PreviewAudioWaveform:
    def __init__(self):
        self.output_dir = folder_paths.get_temp_directory()
        self.type = "temp"
        self.prefix_append = "_temp_" + os.urandom(4).hex()

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "audio": ("AUDIO",),
            }
        }

    RETURN_TYPES = ("AUDIO",)
    RETURN_NAMES = ("audio",)
    FUNCTION = "preview"
    OUTPUT_NODE = True
    CATEGORY = "MultiForge/Audio"

    def preview(self, audio):
        waveform = audio["waveform"]
        sample_rate = audio["sample_rate"]

        full_output_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
            f"MultiForgePreview{self.prefix_append}",
            self.output_dir,
        )

        file = f"{filename}_{counter:05}_.flac"
        filepath = os.path.join(full_output_folder, file)
        _save_flac_av(filepath, waveform, sample_rate)

        return {
            "ui": {
                "audio": [
                    {
                        "filename": file,
                        "subfolder": subfolder,
                        "type": self.type,
                    }
                ]
            },
            "result": (audio,),
        }



NODE_CLASS_MAPPINGS = {
    "MultiForge_LoadAudioWaveform": LoadAudioWaveform,
    "MultiForge_PreviewAudioWaveform": PreviewAudioWaveform,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "MultiForge_LoadAudioWaveform": "Load Audio Waveform",
    "MultiForge_PreviewAudioWaveform": "Preview Audio Waveform",
}