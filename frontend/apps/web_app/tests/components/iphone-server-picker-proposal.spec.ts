import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
const previewRoute = '/dev/preview/ui-proposals/iphone-server-picker/After';

// contract-test: tooling
test('keeps server selection in the signed-out iPhone footer and opens it on demand', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${previewRoute}?chrome=0&theme=light&width=390`);

    const screen = page.getByTestId('iphone-server-picker-proposal');
    const footer = screen.getByTestId('iphone-server-picker-link');
    const sheet = page.getByRole('dialog', { name: 'Choose a server' });
    const signIn = screen.getByRole('button', { name: 'Continue', exact: true });
    await expect(footer).toHaveText('Connect to a self-hosted server');
    await expect(footer).toBeInViewport();
    await expect(sheet).toBeHidden();
    const signInBounds = await signIn.boundingBox();
    const footerBounds = await footer.boundingBox();
    expect(signInBounds).not.toBeNull();
    expect(footerBounds).not.toBeNull();
    if (signInBounds && footerBounds) {
        expect(footerBounds.y).toBeGreaterThanOrEqual(signInBounds.y + signInBounds.height);
    }
    await testInfo.attach('quiet-footer-390', { body: await page.screenshot(), contentType: 'image/png' });

    await footer.focus();
    await footer.press('Enter');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('radio', { name: /Production.*openmates.org/ })).toBeChecked();
    await expect(sheet.getByRole('radio', { name: /Development.*app.dev.openmates.org/ })).toBeVisible();
    await expect(sheet.getByRole('radio', { name: 'Custom URL' })).toBeVisible();
    const sheetBounds = await sheet.boundingBox();
    expect(sheetBounds).not.toBeNull();
    if (sheetBounds) {
        expect(sheetBounds.x).toBeGreaterThanOrEqual(0);
        expect(sheetBounds.x + sheetBounds.width).toBeLessThanOrEqual(390);
    }
    await testInfo.attach('server-sheet-390', { body: await page.screenshot(), contentType: 'image/png' });
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(footer).toBeFocused();

    await footer.click();
    await sheet.getByRole('radio', { name: /Development/ }).check();
    await sheet.getByRole('button', { name: 'Connect' }).click();
    await expect(sheet).toBeHidden();
    await expect(footer).toHaveText('Server: app.dev.openmates.org · Change');

    await footer.click();
    await sheet.getByRole('radio', { name: 'Custom URL' }).check();
    const url = sheet.getByRole('textbox', { name: 'Server URL' });
    await url.fill('http://mates.example.org');
    await url.press('Enter');
    await expect(sheet.getByRole('alert')).toHaveText('Enter an HTTPS server address.');
    await expect(url).toHaveAttribute('aria-invalid', 'true');
    await url.fill('https://example.org');
    await sheet.getByRole('button', { name: 'Connect' }).click();
    await expect(sheet.getByRole('alert')).toHaveText('This address doesn’t appear to run OpenMates.');
    await url.fill('https://offline.example.org');
    await sheet.getByRole('button', { name: 'Connect' }).click();
    await expect(sheet.getByRole('alert')).toHaveText('Couldn’t reach this server. Check the address and try again.');
    await expect(url).toHaveValue('https://offline.example.org');
    await testInfo.attach('custom-server-error-390', { body: await page.screenshot(), contentType: 'image/png' });

    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(footer).toHaveText('Server: app.dev.openmates.org · Change');
    await footer.click();
    await sheet.getByRole('radio', { name: 'Custom URL' }).check();
    await url.fill('https://mates.example.org');
    await sheet.getByRole('button', { name: 'Connect' }).click();
    await expect(footer).toHaveText('Server: mates.example.org · Change');
    await testInfo.attach('self-hosted-footer-390', { body: await page.screenshot(), contentType: 'image/png' });

    await footer.click();
    await sheet.getByRole('radio', { name: /Production/ }).check();
    await sheet.getByRole('button', { name: 'Connect' }).click();
    await expect(footer).toHaveText('Connect to a self-hosted server');
});
