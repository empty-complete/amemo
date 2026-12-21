"""Private subprocess entry point; invoked only within a new mount, PID and network namespace."""

import sys
from pathlib import Path


def main():
    from playwright.sync_api import sync_playwright

    raw = Path("/input.html").read_bytes()
    target = "https://preview.invalid/document"
    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(
            executable_path=sys.argv[1],
            chromium_sandbox=True,
            headless=True,
            args=["--disable-extensions", "--disable-background-networking"],
        )
        context = browser.new_context(accept_downloads=False, offline=True, service_workers="block", permissions=[])
        page = context.new_page()
        served = False

        def handle(route):
            nonlocal served
            request = route.request
            if (
                not served
                and request.url == target
                and request.method == "GET"
                and request.is_navigation_request()
                and request.frame == page.main_frame
            ):
                served = True
                route.fulfill(
                    body=raw,
                    headers={
                        "Content-Type": "text/html; charset=utf-8",
                        "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; "
                        "script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'",
                    },
                )
            else:
                route.abort()

        context.route("**/*", handle)
        page.goto(target, timeout=3000)
        page.wait_for_timeout(250)
        if page.url != target or len(context.pages) != 1:
            raise ValueError("navigation_blocked")
        text = page.locator("body").inner_text(timeout=1000)
        if len(text.encode()) > 262144:
            raise ValueError("document_too_large")
        sys.stdout.buffer.write(text.encode())
        browser.close()


if __name__ == "__main__":
    main()
