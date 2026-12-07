"""Console screenshots. Needs `npx vite preview --port 4330` running in web/."""
import asyncio
import sys
from pathlib import Path

from playwright.async_api import async_playwright

OUT = Path(__file__).parent
SECTIONS = {"scoreboard.png": "#sb-title", "ablations.png": "#ab-title", "hillclimb.png": "#hc-title", "claims.png": "#cl-title"}


async def main(url: str = "http://localhost:4330/") -> None:
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="chrome") if "--chrome" in sys.argv else await p.chromium.launch()
        page = await b.new_page(viewport={"width": 1320, "height": 900}, device_scale_factor=1, reduced_motion="reduce")
        await page.goto(url)
        await page.wait_for_selector("#sb-title")
        await page.wait_for_timeout(600)
        await page.locator(".bar--call").nth(8).hover()
        await page.locator(".floor").screenshot(path=OUT / "floor.png")
        await page.get_by_role("button", name="One agent").click()
        await page.wait_for_timeout(300)
        await page.locator(".bar--call").nth(10).hover()
        await page.locator(".floor").screenshot(path=OUT / "floor-single-agent.png")
        await page.get_by_role("button", name="Shipped harness").click()
        await page.screenshot(path=OUT / "overview.png", full_page=True)
        for name, sel in SECTIONS.items():
            await page.locator(sel).locator("xpath=ancestor::section[1]").screenshot(path=OUT / name)
        await b.close()


if __name__ == "__main__":
    asyncio.run(main())
