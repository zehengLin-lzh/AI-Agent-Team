"""Hugging Face — its Inference Providers router, or a local TGI server.

  1. Inference Providers (cloud): needs a token with the "Make calls to
     Inference Providers" permission (HF_TOKEN).
  2. A local text-generation-inference server: set HF_API_URL to its address.

Both speak the OpenAI chat format. HF_MODEL replaces the default model.
"""
from __future__ import annotations

import os

from agent_team.llm.openai_compat import OpenAICompatProvider

ROUTER_URL = "https://router.huggingface.co"
HF_DEFAULT_MODEL = "deepseek-ai/DeepSeek-V4.1-Flash"


class HuggingFaceProvider(OpenAICompatProvider):
    name = "huggingface"
    default_model = HF_DEFAULT_MODEL
    max_tokens = 16000
    models = [HF_DEFAULT_MODEL]

    def __init__(self):
        super().__init__()
        url = os.environ.get("HF_API_URL", "").strip().rstrip("/") or ROUTER_URL
        self._is_local = "localhost" in url or "127.0.0.1" in url
        self.api_base = f"{url}/v1"
        # A server of your own needs no token.
        self.key_provider = "" if self._is_local else "huggingface"
        self._active_model = os.environ.get("HF_MODEL", "").strip() or HF_DEFAULT_MODEL
        self.models = list(dict.fromkeys([self._active_model, *type(self).models]))

    def _check_url(self) -> str:
        # The router's model list is public; this address answers only to a good token.
        return super()._check_url() if self._is_local else "https://huggingface.co/api/whoami-v2"
