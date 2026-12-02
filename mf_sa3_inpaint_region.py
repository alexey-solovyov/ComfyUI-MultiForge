SA3_INPAINT_REGION = "SA3_INPAINT_REGION"


class MultiForgeSA3InpaintRegion:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "start_seconds": ("FLOAT", {"default": 4.0, "min": 0.0, "max": 384.0, "step": 0.01}),
                "end_seconds": ("FLOAT", {"default": 8.0, "min": 0.0, "max": 384.0, "step": 0.01}),
            }
        }

    RETURN_TYPES = (SA3_INPAINT_REGION,)
    RETURN_NAMES = ("region",)
    FUNCTION = "get_region"
    CATEGORY = "MultiForge/Audio"

    @classmethod
    def VALIDATE_INPUTS(cls, start_seconds, end_seconds):
        if start_seconds is None or end_seconds is None:
            return True
        if start_seconds >= end_seconds:
            return f"End time ({end_seconds:g}s) must be greater than start time ({start_seconds:g}s)."
        return True

    def get_region(self, start_seconds, end_seconds):
        if end_seconds <= start_seconds:
            raise ValueError("Stable Audio 3 inpaint region end must be after its start.")
        return ((float(start_seconds), float(end_seconds)),)


NODE_CLASS_MAPPINGS = {
    "MultiForge_SA3InpaintRegion": MultiForgeSA3InpaintRegion,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "MultiForge_SA3InpaintRegion": "SA3 Inpaint Region",
}
