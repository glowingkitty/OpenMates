// playwright-account: not_required reason=isolated_component_preview
import { expect, test } from '../helpers/cookie-audit';

// contract-test: tooling
test('previews the Apple app preference with Automatic selected by default', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1200, height: 900 });
    const baseline = await page.goto('/dev/preview/ui-proposals/apple-offline-transcription-model/Before?chrome=0&theme=light&width=390');
    expect(baseline?.status(), 'The current settings component must load independently').toBe(200);
    await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'AI', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Offline transcription model' })).toHaveCount(0);
    await testInfo.attach('apple-offline-transcription-current-settings', {
        body: await page.getByTestId('component-preview-canvas').screenshot(),
        contentType: 'image/png'
    });
    const proposal = await page.goto('/dev/preview/ui-proposals/apple-offline-transcription-model/After?chrome=0&theme=light&width=390');
    expect(proposal?.status(), 'The proposed settings component must load independently').toBe(200);
    await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
    const model = page.getByRole('combobox', { name: 'Offline transcription model' });
    await expect(model).toHaveText('Automatic');
    await testInfo.attach('apple-offline-transcription-setting', {
        body: await page.getByTestId('component-preview-canvas').screenshot(),
        contentType: 'image/png'
    });

    await model.click();
    await expect(page.getByRole('option', { name: 'Automatic' })).toBeVisible();
    await expect(page.getByRole('option', { name: 'Apple', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'Voz', exact: true })).toBeVisible();
    await testInfo.attach('apple-offline-transcription-model-options', {
        body: await page.getByTestId('component-preview-canvas').screenshot(),
        contentType: 'image/png'
    });
    for (const option of ['Apple', 'Voz', 'Automatic']) {
        await page.getByRole('option', { name: option, exact: true }).click();
        await expect(model).toHaveText(option);
        if (option !== 'Automatic') await model.click();
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(model).toBeVisible();
    await testInfo.attach('apple-offline-transcription-setting-phone', {
        body: await page.getByTestId('component-preview-canvas').screenshot(),
        contentType: 'image/png'
    });

    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto('/dev/preview/compare/apple-offline-transcription-model');
    await expect(page.getByTestId('ui-compare-title')).toHaveText('Offline transcription model in Apple app settings');
    const currentCapture = page.getByTestId('ui-compare-before').getByRole('img', { name: 'Current layout' });
    await expect(currentCapture).toBeVisible();
    await expect.poll(() => currentCapture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1200);
    const proposedCapture = page.getByTestId('ui-compare-after').getByRole('img', { name: 'Proposed layout' });
    await expect(proposedCapture).toBeVisible();
    await expect.poll(() => proposedCapture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1200);
    await testInfo.attach('apple-offline-transcription-comparison', {
        body: await page.getByTestId('ui-compare').screenshot({ animations: 'disabled' }),
        contentType: 'image/png'
    });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await testInfo.attach('apple-offline-transcription-comparison-phone', {
        body: await page.getByTestId('ui-compare').screenshot({ animations: 'disabled' }),
        contentType: 'image/png'
    });
    const [interactive] = await Promise.all([
        page.context().waitForEvent('page'),
        page.getByRole('link', { name: 'Open interactive preview' }).click()
    ]);
    await expect(interactive).toHaveURL(/\/dev\/preview\/ui-proposals\/apple-offline-transcription-model\/After\?/);
    await expect(interactive.getByRole('combobox', { name: 'Offline transcription model' })).toHaveText('Automatic', { timeout: 30_000 });
});
