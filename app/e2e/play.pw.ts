import { expect, test, type Page } from "@playwright/test";

/**
 * Full matches through the real UI: one against the contract's FHE bot, and a free duel between two
 * browsers that goes through the Zama coin flip. Every match must end on the result screen with
 * "✓ The math checks out", the app's own re-check of every revealed value against the chain, and
 * with the KMS signatures on those values verified in the browser against the KMSVerifier's signers.
 */

test.describe.configure({ mode: "serial" });

async function openAs(page: Page, dev: number, query = "") {
  await page.addInitScript(() => {
    localStorage.setItem("rocket.gfx", "lite");
    // software WebGL runs at a few frames a second: let the scene clock keep real time
    (window as { __simMaxDt?: number }).__simMaxDt = 0.5;
  });
  await page.goto(`/?dev=${dev}${query}`);
}

/** Fire whenever it is this player's turn, until the result screen shows. */
async function playUntilOver(page: Page, powers: number[]) {
  const over = page.getByRole("button", { name: /Check the math/ });
  const fire = page.locator(".fire-btn");
  let k = 0;
  while (!(await over.isVisible())) {
    if ((await fire.isVisible()) && (await fire.isEnabled())) {
      const power = String(powers[k++ % powers.length]);
      const input = page.locator(".power-input");
      // focusing the field re-renders it (and drops a select-all), so focus first, then fill
      await input.focus();
      await input.fill(power);
      await expect(input).toHaveValue(power);
      await fire.click();
      await expect(fire).toBeHidden({ timeout: 60_000 });
    }
    await page.waitForTimeout(400);
  }
  return k;
}

async function expectVerified(page: Page) {
  const check = page.getByRole("button", { name: /Check the math/ });
  await expect(check).toHaveText(/✓/);
  await check.click();
  await expect(page.getByText("✓ The math checks out")).toBeVisible();
  await expect(page.getByText(/✓ \d+ of \d+ nodes signed/)).toBeVisible();
}

test("a match against the FHE bot, played through the UI, verifies", async ({ page }) => {
  await openAs(page, 5);
  await page.locator(".play-trigger").click();
  await page.getByRole("tab", { name: /vs FHE Bot/ }).click();
  await page.getByRole("button", { name: /Launch vs FHE Bot/ }).click();
  await expect(page.getByText("YOUR SHOT", { exact: true })).toBeVisible({ timeout: 60_000 });
  const fired = await playUntilOver(page, [30_000, 60_000, 45_000]);
  expect(fired).toBeGreaterThan(0);
  await expectVerified(page);
});

test("a free duel between two browsers: coin flip, alternating turns, verified result", async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  const guest = await (await browser.newContext()).newPage();

  await openAs(host, 5);
  await host.locator(".play-trigger").click();
  await host.getByRole("tab", { name: /vs Player/ }).click();
  await host.getByRole("radio", { name: /FREE/ }).click();
  await host.getByRole("button", { name: "Invite Link" }).click();
  await expect(host).toHaveURL(/[?&]match=\d+/, { timeout: 60_000 });
  const id = new URL(host.url()).searchParams.get("match");

  await openAs(guest, 6, `&match=${id}`);
  await guest.getByRole("radio", { name: "Tails" }).click();
  await guest.getByRole("button", { name: /Accept Free Duel/ }).click();

  // the coin decides who opens; both screens show the result of the flip
  for (const p of [host, guest]) await expect(p.getByText(/COIN: (HEADS|TAILS)/)).toBeVisible({ timeout: 90_000 });

  await Promise.all([playUntilOver(host, [20_000, 70_000, 40_000]), playUntilOver(guest, [35_000, 55_000, 25_000])]);
  for (const p of [host, guest]) await expectVerified(p);
});

test("stakes are Zama's confidential USDC: shield test USDC, then cash out with a KMS-checked decryption", async ({ page }) => {
  await openAs(page, 7);
  await page.getByRole("button", { name: "+1K cUSDC" }).click();
  // mint → approve → wrap; a dev wallet decrypts its balance as soon as it changes
  await expect(page.getByRole("button", { name: /^● ?1000 cUSDC$/ })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "→ USDC" }).click();
  await expect(page.getByText(/Cashed out 1000 USDC to your wallet · \d+ of \d+ KMS nodes signed ✓/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: /^● ?0 cUSDC$/ })).toBeVisible();
});
