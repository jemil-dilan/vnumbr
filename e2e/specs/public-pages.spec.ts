import { expect, test } from '@playwright/test';

test.describe('public pages render', () => {
  test('landing shows the two products', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('h1').first()).toBeVisible();
  });

  test('instant and rental catalogs open', async ({ page }) => {
    await page.goto('/numbers');
    await expect(page.locator('h1').first()).toBeVisible();
    await page.goto('/rent');
    await expect(page.locator('h1').first()).toBeVisible();
  });

  test('legal index and documents render from the footer link', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Mentions légales & CGV' }).click();
    await expect(page.getByRole('heading', { name: 'Informations légales' })).toBeVisible();
    await page.getByRole('link', { name: 'Conditions générales de vente' }).click();
    await expect(page.locator('h1')).toContainText('Conditions générales de vente');
  });
});
