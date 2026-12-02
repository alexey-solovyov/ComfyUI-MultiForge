import os
import io
import json
import av
import folder_paths
from comfy.cli_args import args

class SaveAudioWaveform:
    def __init__(self):
        self.output_dir = folder_paths.get_output_directory()
        self.type = "output"
        self.prefix_append = ""

    @classmethod
    def INPUT_TYPES(s):
        return {
            "required": {
                "audio": ("AUDIO",),
                "filename_prefix": ("STRING", {"default": "audio/ComfyUI"}),
                "format": (["flac", "mp3", "opus"], {"default": "flac"}),
                "quality": (["V0", "128k", "320k", "64k", "96k", "192k"], {"default": "V0"}),
            },
            "hidden": {"prompt": "PROMPT", "extra_pnginfo": "EXTRA_PNGINFO"},
        }

    RETURN_TYPES = ("AUDIO",)
    RETURN_NAMES = ("audio",)
    FUNCTION = "save_audio"
    OUTPUT_NODE = True
    CATEGORY = "MultiForge/Audio"

    def save_audio(self, audio, filename_prefix="ComfyUI", format="flac", quality="V0", prompt=None, extra_pnginfo=None):
        filename_prefix += self.prefix_append
        full_output_folder, filename, counter, subfolder, filename_prefix = folder_paths.get_save_image_path(
            filename_prefix, self.output_dir
        )
        results = []

        metadata = {}
        if not args.disable_metadata:
            if prompt is not None:
                metadata["prompt"] = json.dumps(prompt)
            if extra_pnginfo is not None:
                for x in extra_pnginfo:
                    metadata[x] = json.dumps(extra_pnginfo[x])

        opus_supported_rates = [8000, 12000, 16000, 24000, 48000]

        for (batch_number, single_waveform) in enumerate(audio["waveform"].cpu()):
            filename_with_batch_num = filename.replace("%batch_num%", str(batch_number))
            file = f"{filename_with_batch_num}_{counter:05}_.{format}"
            filepath = os.path.join(full_output_folder, file)

            sample_rate = audio["sample_rate"]
            waveform = single_waveform

            if format == "opus":
                if sample_rate > 48000:
                    sample_rate = 48000
                elif sample_rate not in opus_supported_rates:
                    for rate in sorted(opus_supported_rates):
                        if rate > sample_rate:
                            sample_rate = rate
                            break
                    if sample_rate not in opus_supported_rates:
                        sample_rate = 48000

                if sample_rate != audio["sample_rate"]:
                    import torchaudio
                    waveform = torchaudio.functional.resample(waveform, audio["sample_rate"], sample_rate)

            output_buffer = io.BytesIO()
            output_container = av.open(output_buffer, mode="w", format=format)

            for key, value in metadata.items():
                output_container.metadata[key] = value

            layout = "mono" if waveform.shape[0] == 1 else "stereo"

            if format == "opus":
                out_stream = output_container.add_stream("libopus", rate=sample_rate, layout=layout)
                bit_rates = {"64k": 64000, "96k": 96000, "128k": 128000, "192k": 192000, "320k": 320000}
                out_stream.bit_rate = bit_rates.get(quality, 128000)
            elif format == "mp3":
                out_stream = output_container.add_stream("libmp3lame", rate=sample_rate, layout=layout)
                if quality == "V0":
                    out_stream.codec_context.qscale = 1
                elif quality == "128k":
                    out_stream.bit_rate = 128000
                elif quality == "320k":
                    out_stream.bit_rate = 320000
                else:
                    out_stream.codec_context.qscale = 1
            else:
                out_stream = output_container.add_stream("flac", rate=sample_rate, layout=layout)

            frame = av.AudioFrame.from_ndarray(
                waveform.movedim(0, 1).reshape(1, -1).float().numpy(),
                format="flt",
                layout=layout,
            )
            frame.sample_rate = sample_rate
            frame.pts = 0
            output_container.mux(out_stream.encode(frame))
            output_container.mux(out_stream.encode(None))
            output_container.close()

            output_buffer.seek(0)
            with open(filepath, "wb") as f:
                f.write(output_buffer.getbuffer())

            results.append({
                "filename": file,
                "subfolder": subfolder,
                "type": self.type
            })
            counter += 1

        return {"ui": {"audio": results}, "result": (audio,)}

NODE_CLASS_MAPPINGS = {
    "SaveAudioWaveform": SaveAudioWaveform
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "SaveAudioWaveform": "Save Audio Waveform"
}
