from .mf_save_audio_waveform import SaveAudioWaveform
from .mf_load_preview_waveform import LoadAudioWaveform, PreviewAudioWaveform
from .mf_audio_inpaint_region import AudioInpaintRegionSelector, AudioInpaintComposite
from .mf_audio_trim_pad import MultiForgeAudioTrimPad
from .mf_apollo_restore import ApolloAudioRestore
from .mf_sa3_inpaint_region import MultiForgeSA3InpaintRegion

NODE_CLASS_MAPPINGS = {
    "SaveAudioWaveform": SaveAudioWaveform,
    "MultiForge_LoadAudioWaveform": LoadAudioWaveform,
    "MultiForge_PreviewAudioWaveform": PreviewAudioWaveform,
    "AudioInpaintRegionSelector": AudioInpaintRegionSelector,
    "AudioInpaintComposite": AudioInpaintComposite,
    "MultiForge_AudioTrimPad": MultiForgeAudioTrimPad,
    "ApolloAudioRestore": ApolloAudioRestore,
    "MultiForge_SA3InpaintRegion": MultiForgeSA3InpaintRegion,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "SaveAudioWaveform": "Save Audio Waveform",
    "MultiForge_LoadAudioWaveform": "Load Audio Waveform",
    "MultiForge_PreviewAudioWaveform": "Preview Audio Waveform",
    "AudioInpaintRegionSelector": "SA3 Inpaint / Stitch Region",
    "AudioInpaintComposite": "SA3 Inpaint Composite (Lossless)",
    "MultiForge_AudioTrimPad": "Audio Trim & Pad",
    "ApolloAudioRestore": "Apollo Audio Restore (44.1kHz)",
    "MultiForge_SA3InpaintRegion": "SA3 Inpaint Region",
}

WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
