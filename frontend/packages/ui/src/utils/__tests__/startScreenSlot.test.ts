import { describe, expect, it } from 'vitest';
import { START_SLOT_DUE_SOON_MS, chooseStartSlot } from '../startScreenSlot';

const now = Date.UTC(2026, 11, 22, 12);
const hour = 60 * 60 * 1000;

describe('chooseStartSlot', () => {
  // contract-test: supporting surface=gui.web assertions=continue-carousel.app-beta-card
  it('shows the app card first when the appointment is more than a day away', () => {
    expect(chooseStartSlot({ appOffered: true, hasUpcoming: true, upcomingStartsAt: now + 3 * 24 * hour, now })).toBe('app');
  });

  // contract-test: supporting surface=gui.web assertions=continue-carousel.app-beta-card
  it('lets an appointment within 24 hours take the slot', () => {
    expect(chooseStartSlot({ appOffered: true, hasUpcoming: true, upcomingStartsAt: now + 3 * hour, now })).toBe('upcoming');
    expect(chooseStartSlot({ appOffered: true, hasUpcoming: true, upcomingStartsAt: now + START_SLOT_DUE_SOON_MS, now })).toBe('upcoming');
  });

  // contract-test: supporting surface=gui.web assertions=continue-carousel.app-beta-card
  it('shows the appointment once the app card is closed or not offered', () => {
    expect(chooseStartSlot({ appOffered: false, hasUpcoming: true, upcomingStartsAt: now + 3 * 24 * hour, now })).toBe('upcoming');
  });

  // contract-test: supporting surface=gui.web assertions=continue-carousel.app-beta-card
  it('shows the app card alone, or nothing, without an appointment', () => {
    expect(chooseStartSlot({ appOffered: true, hasUpcoming: false, upcomingStartsAt: null, now })).toBe('app');
    expect(chooseStartSlot({ appOffered: false, hasUpcoming: false, upcomingStartsAt: null, now })).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=continue-carousel.app-beta-card
  it('keeps the app card first when the appointment time is unknown', () => {
    expect(chooseStartSlot({ appOffered: true, hasUpcoming: true, upcomingStartsAt: null, now })).toBe('app');
  });
});
