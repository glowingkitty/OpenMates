// playwright-account: not_required reason=isolated_component_preview
import { expect, test } from '../helpers/cookie-audit';

// contract-test: tooling
test('captures the canonical Apple settings and checks all offline transcription choices', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1200, height: 900 });
    const baseline = await page.goto('/dev/preview/ui-proposals/apple-offline-transcription-model/Before?chrome=0&theme=light&width=390');
    expect(baseline?.status(), 'The current settings component must load independently').toBe(200);
    await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'AI', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Offline transcription model' })).toHaveCount(0);
    await testInfo.attach('apple-offline-transcription-current-settings', {
        body: await page.getByTestId('apple-speech-settings-page').screenshot({ animations: 'disabled' }),
        contentType: 'image/png'
    });
    const proposal = await page.goto('/dev/preview/ui-proposals/apple-offline-transcription-model/After?chrome=0&theme=light&width=390');
    expect(proposal?.status(), 'The proposed settings component must load independently').toBe(200);
    await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
    const model = page.getByRole('combobox', { name: 'Offline transcription model' });
    await expect(model).toHaveValue('automatic');
    await expect(model.locator('option')).toHaveText(['Automatic', 'Apple', 'Voz']);
    await expect(page.getByText('On-device transcription uses no credits.')).toBeVisible();
    await expect(page.getByText('Uses Apple when your device and language support it, and Voz otherwise.')).toBeVisible();
    await testInfo.attach('apple-offline-transcription-setting', {
        body: await page.getByTestId('apple-speech-settings-page').screenshot({ animations: 'disabled' }),
        contentType: 'image/png'
    });

    for (const option of ['apple', 'voz', 'automatic']) {
        await model.selectOption(option);
        await expect(model).toHaveValue(option);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(model).toBeVisible();
    await testInfo.attach('apple-offline-transcription-setting-phone', {
        body: await page.getByTestId('component-preview-canvas').screenshot(),
        contentType: 'image/png'
    });

});

// contract-test: tooling
test('shows the Apple settings comparison and opens the canonical picker', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto('/dev/preview/compare/apple-offline-transcription-model');
    await expect(page.getByTestId('ui-compare-title')).toHaveText('Offline transcription model in Apple app settings');
    const currentCapture = page.getByTestId('ui-compare-before').getByRole('img', { name: 'Current layout' });
    await expect(currentCapture).toBeVisible();
    await expect.poll(() => currentCapture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(390);
    const proposedCapture = page.getByTestId('ui-compare-after').getByRole('img', { name: 'Proposed layout' });
    await expect(proposedCapture).toBeVisible();
    await expect.poll(() => proposedCapture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(390);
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
    await expect(interactive.getByRole('combobox', { name: 'Offline transcription model' })).toHaveValue('automatic', { timeout: 30_000 });
});
