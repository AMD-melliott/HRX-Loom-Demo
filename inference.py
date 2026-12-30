"""Validate OpenAI-style completions and relay streaming chat as NDJSON."""
import json
import time

import requests


def tokens(body, field):
    usage = body.get("usage")
    n = usage.get(field) if isinstance(usage, dict) else None
    return n if type(n) is int and n >= 0 else None


def content(body):
    try:
        answer = body["choices"][0]["message"]["content"]
        if not body.get("error") and isinstance(answer, str) and answer.strip():
            return answer
    except (IndexError, TypeError, KeyError):
        pass
    raise ValueError("No assistant content in completion")


def event(**fields):
    return json.dumps(fields) + "\n"


def chat(session, url, payload, timeout):
    started = time.perf_counter()
    first = None
    count = prompt = None
    try:
        # Some endpoints support streaming but reject usage options.
        for options in ({"stream": True, "stream_options": {"include_usage": True}},
                        {"stream": True}, {}):
            response = session.post(url, json={**payload, **options}, stream=True, timeout=timeout)
            if response.status_code not in (400, 422) or not options:
                break
            response.close()
        with response:
            response.raise_for_status()
            if "text/event-stream" in response.headers.get("Content-Type", ""):
                done = False
                for line in response.iter_lines(chunk_size=1):
                    if not line.startswith(b"data:"):
                        continue
                    data = line[5:].strip()
                    if data == b"[DONE]":
                        done = True
                        break
                    chunk = json.loads(data)
                    if chunk.get("error"):
                        raise ValueError("Backend stream error")
                    if chunk.get("usage"):
                        count = tokens(chunk, "completion_tokens")
                        prompt = tokens(chunk, "prompt_tokens")
                    if not chunk.get("choices"):
                        continue
                    choice = chunk["choices"][0]
                    done |= bool(choice.get("finish_reason"))
                    text = (choice.get("delta") or {}).get("content")
                    if isinstance(text, str) and text:
                        if first is None:
                            first = time.perf_counter() - started
                        yield event(text=text, first=first, at=time.perf_counter() - started)
                if not done or first is None:
                    raise ValueError("Incomplete or empty stream")
            else:
                body = response.json()
                answer = content(body)
                count = tokens(body, "completion_tokens")
                prompt = tokens(body, "prompt_tokens")
                yield event(text=answer)
        elapsed = time.perf_counter() - started
        yield event(done=True, seconds=elapsed, first=first, completion_tokens=count,
                    prompt_tokens=prompt, rate=count / elapsed if count is not None and elapsed else None)
    except requests.HTTPError as e:
        yield event(error=f"Backend returned HTTP {e.response.status_code}")
    except (ValueError, AttributeError, TypeError, KeyError, IndexError, requests.RequestException) as e:
        yield event(error=f"Completion failed or interrupted ({type(e).__name__})")
