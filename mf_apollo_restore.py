import os
import sys
import subprocess

# 1. Автоустановка зависимостей в python_embeded
def ensure_package(pkg_name, import_name=None):
    import_name = import_name or pkg_name
    try:
        __import__(import_name)
    except ImportError:
        print(f"[MultiForge: Apollo] Installing {pkg_name}...")
        subprocess.check_call([sys.executable, "-m", "pip", "install", pkg_name])

ensure_package("omegaconf")
ensure_package("ml-collections", "ml_collections")

import torch
import torchaudio
import folder_paths
import comfy.model_management as mm

from .look2hear.models import BaseModel

apollo_models_dir = os.path.join(folder_paths.models_dir, "apollo")
folder_paths.add_model_folder_path("apollo", apollo_models_dir)


# Пресеты архитектур под разные чекпоинты
ARCH_CONFIGS = {
    "Standard (dim=256, layers=6) - Original": {"feature_dim": 256, "layer": 6},
    "Medium/Large (dim=384, layers=6) - Lew's / Custom": {"feature_dim": 384, "layer": 6},
    "XL (dim=384, layers=8) - Heavy checkpoints": {"feature_dim": 384, "layer": 8},
}


class ApolloAudioRestore:
    def __init__(self):
        self.model = None
        self.current_signature = None

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "audio": ("AUDIO",),
                "model_name": (folder_paths.get_filename_list("apollo"),),
                "architecture": (list(ARCH_CONFIGS.keys()), {"default": "Standard (dim=256, layers=6) - Original"}),
                "chunk_seconds": ("FLOAT", {"default": 8.0, "min": 2.0, "max": 30.0, "step": 0.5}),
                "overlap_seconds": ("FLOAT", {"default": 1.0, "min": 0.1, "max": 5.0, "step": 0.1}),
            }
        }

    RETURN_TYPES = ("AUDIO",)
    RETURN_NAMES = ("restored_audio",)
    FUNCTION = "restore"
    CATEGORY = "MultiForge/Audio"

    def load_model(self, model_path, arch_key, device):
        signature = (model_path, arch_key)
        if self.model is None or self.current_signature != signature:
            cfg = ARCH_CONFIGS[arch_key]
            self.model = BaseModel.from_pretrain(
                model_path,
                sr=44100,
                win=20,
                feature_dim=cfg["feature_dim"],
                layer=cfg["layer"]
            )
            self.model.eval()
            self.current_signature = signature
        self.model.to(device)

    def restore(self, audio, model_name, architecture, chunk_seconds, overlap_seconds):
        device = mm.get_torch_device()
        model_path = folder_paths.get_full_path("apollo", model_name)
        self.load_model(model_path, architecture, device)

        waveform = audio["waveform"]
        orig_sr = audio["sample_rate"]
        target_sr = 44100

        if orig_sr != target_sr:
            resampler = torchaudio.transforms.Resample(orig_freq=orig_sr, new_freq=target_sr).to(waveform.device)
            wav = resampler(waveform)
        else:
            wav = waveform.clone()

        batch_size, channels, total_samples = wav.shape
        chunk_size = int(chunk_seconds * target_sr)
        overlap_size = int(overlap_seconds * target_sr)
        step_size = chunk_size - overlap_size

        if step_size <= 0:
            raise ValueError("chunk_seconds must be greater than overlap_seconds")

        if total_samples <= chunk_size:
            with torch.no_grad():
                out = self.model(wav.to(device)).cpu()
            return ({"waveform": out, "sample_rate": target_sr},)

        output = torch.zeros_like(wav, dtype=torch.float32)
        weight = torch.zeros_like(wav, dtype=torch.float32)

        fade = torch.ones(chunk_size, dtype=torch.float32)
        if overlap_size > 0:
            fade[:overlap_size] = torch.linspace(0.0, 1.0, overlap_size)
            fade[-overlap_size:] = torch.linspace(1.0, 0.0, overlap_size)
        fade = fade.view(1, 1, -1)

        with torch.no_grad():
            for start in range(0, total_samples, step_size):
                end = min(start + chunk_size, total_samples)
                chunk = wav[:, :, start:end]
                actual_len = chunk.shape[-1]

                if actual_len < chunk_size:
                    pad_len = chunk_size - actual_len
                    chunk_padded = torch.nn.functional.pad(chunk, (0, pad_len))
                else:
                    chunk_padded = chunk

                restored_chunk = self.model(chunk_padded.to(device)).cpu()
                restored_chunk = restored_chunk[:, :, :actual_len]

                current_fade = fade[:, :, :actual_len].clone()
                if start == 0:
                    current_fade[:, :, :overlap_size] = 1.0
                if end == total_samples:
                    current_fade[:, :, -overlap_size:] = 1.0

                output[:, :, start:end] += restored_chunk * current_fade
                weight[:, :, start:end] += current_fade

        output = output / torch.clamp(weight, min=1e-8)

        if mm.should_use_fp16():
            self.model.to("cpu")
            mm.soft_empty_cache()

        return ({"waveform": output, "sample_rate": target_sr},)


NODE_CLASS_MAPPINGS = {
    "ApolloAudioRestore": ApolloAudioRestore
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ApolloAudioRestore": "Apollo Audio Restore (44.1kHz)"
}
