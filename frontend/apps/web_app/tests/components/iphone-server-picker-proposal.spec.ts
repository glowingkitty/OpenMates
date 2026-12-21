import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
const previewRoute = '/dev/preview/ui-proposals/iphone-server-picker/After';

// contract-test: tooling
test('shows the signed-out server choices and custom URL errors on iPhone', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${previewRoute}?chrome=0&theme=light&width=390`);

    const screen = page.getByTestId('iphone-server-picker-proposal');
    const picker = screen.getByRole('combobox', { name: 'Server' });
    await expect(picker).toContainText('Production · openmates.org');
    await expect(screen.getByRole('heading', { name: 'Log in', exact: true })).toBeVisible();
    const productionBounds = await picker.boundingBox();
    const screenBounds = await screen.boundingBox();
    expect(productionBounds).not.toBeNull();
    expect(screenBounds).not.toBeNull();
    if (productionBounds && screenBounds) {
        const leftInset = productionBounds.x - screenBounds.x;
        const rightInset = screenBounds.x + screenBounds.width - productionBounds.x - productionBounds.width;
        expect(leftInset).toBeGreaterThan(0);
        expect(rightInset).toBeCloseTo(leftInset, 0);
    }
    await testInfo.attach('production-default-390', { body: await page.screenshot(), contentType: 'image/png' });

    await picker.focus();
    await picker.press('ArrowDown');
    const choices = page.getByRole('listbox', { name: 'Server' });
    await expect(choices.getByRole('option', { name: 'Production · openmates.org' })).toBeVisible();
    await expect(choices.getByRole('option', { name: 'Development · app.dev.openmates.org' })).toBeVisible();
    await expect(choices.getByRole('option', { name: 'Custom URL' })).toBeVisible();
    await testInfo.attach('server-options-390', { body: await page.screenshot(), contentType: 'image/png' });
    await picker.press('Escape');
    await expect(choices).toBeHidden();

    await picker.click();
    await choices.getByRole('option', { name: 'Development · app.dev.openmates.org' }).click();
    await expect(picker).toContainText('Development · app.dev.openmates.org');
    await picker.click();
    await choices.getByRole('option', { name: 'Custom URL' }).click();

    const url = screen.getByRole('textbox', { name: 'Server URL' });
    await url.fill('http://mates.example.org');
    await url.press('Enter');
    await expect(screen.getByRole('alert')).toHaveText('Enter an HTTPS server address.');
    await expect(url).toHaveAttribute('aria-invalid', 'true');
    await url.fill('https://example.org');
    await screen.getByRole('button', { name: 'Connect' }).click();
    await expect(screen.getByRole('alert')).toHaveText('This address doesn’t appear to run OpenMates.');
    await url.fill('https://mates.example.org');
    await screen.getByRole('button', { name: 'Connect' }).click();
    await expect(screen.getByRole('alert')).toHaveText('Couldn’t reach this server. Check the address and try again.');
    await expect(url).toHaveValue('https://mates.example.org');
    const bounds = await screen.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390);
    await testInfo.attach('unreachable-custom-server-390', { body: await screen.screenshot(), contentType: 'image/png' });
});
