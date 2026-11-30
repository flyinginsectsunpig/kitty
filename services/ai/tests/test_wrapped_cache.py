import threading

from kitty_ai.wrapped.lines import Words
from kitty_ai.wrapped.routes import WordsCache

W = Words("t", {})


def test_keeps_answers_until_they_expire():
    clock = [0.0]
    cache = WordsCache(size=10, seconds=60, now=lambda: clock[0])
    cache.put("k", W, "ai")
    assert cache.get("k") == (W, "ai")
    clock[0] = 61
    assert cache.get("k") is None


def test_drops_the_oldest_past_its_size():
    cache = WordsCache(size=2, seconds=60, now=lambda: 0.0)
    for key in ("a", "b", "c"):
        cache.put(key, W, "ai")
    assert cache.get("a") is None
    assert cache.get("c") == (W, "ai")


def test_many_threads_at_the_cap_never_fail():
    cache = WordsCache(size=20, seconds=60, now=lambda: 0.0)
    errors: list[Exception] = []

    def work(n: int):
        try:
            for i in range(300):
                key = f"{n}-{i % 40}"
                cache.put(key, W, "ai")
                cache.get(f"{(n + 1) % 8}-{i % 40}")
        except Exception as e:  # noqa: BLE001 - any failure is the finding
            errors.append(e)

    threads = [threading.Thread(target=work, args=(n,)) for n in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert len(cache) <= 20
