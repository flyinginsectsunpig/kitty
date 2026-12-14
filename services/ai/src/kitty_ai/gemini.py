"""The Gemini client every feature uses, so a stalled or dropped request fails the same way everywhere."""

import httpx
from google import genai
from google.genai import types


def gemini_client(api_key: str, timeout_ms: int) -> genai.Client:
    # The library's own default is no timeout. It also needs our httpx client: left to itself it uses httpx2, whose
    # timeouts aren't httpx.TimeoutException, so a stall would be an unknown error instead of "busy".
    return genai.Client(
        api_key=api_key, http_options=types.HttpOptions(timeout=timeout_ms, httpx_client=httpx.Client())
    )
