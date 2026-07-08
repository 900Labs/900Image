import { describe, it, expect, beforeEach, vi } from 'vitest';
import { toast } from '../stores/toast.svelte';

describe('Toast store', () => {
  beforeEach(() => {
    toast.toasts = [];
    vi.restoreAllMocks();
  });

  it('starts with no toasts', () => {
    expect(toast.toasts).toHaveLength(0);
  });

  it('adds an info toast', () => {
    toast.info('Hello');
    expect(toast.toasts).toHaveLength(1);
    expect(toast.toasts[0].type).toBe('info');
    expect(toast.toasts[0].message).toBe('Hello');
  });

  it('adds an error toast', () => {
    toast.error('Bad thing');
    expect(toast.toasts[0].type).toBe('error');
  });

  it('adds a success toast', () => {
    toast.success('Good thing');
    expect(toast.toasts[0].type).toBe('success');
  });

  it('dismisses a toast by id', () => {
    toast.info('To dismiss');
    const id = toast.toasts[0].id;
    toast.dismiss(id);
    expect(toast.toasts).toHaveLength(0);
  });

  it('auto-dismisses after timeout', () => {
    vi.useFakeTimers();
    toast.info('Auto dismiss');
    expect(toast.toasts).toHaveLength(1);
    vi.advanceTimersByTime(4000);
    expect(toast.toasts).toHaveLength(0);
    vi.useRealTimers();
  });

  it('does not dismiss wrong id', () => {
    toast.info('Keep me');
    toast.dismiss('nonexistent-id');
    expect(toast.toasts).toHaveLength(1);
  });

  it('adds multiple toasts', () => {
    toast.info('First');
    toast.error('Second');
    toast.success('Third');
    expect(toast.toasts).toHaveLength(3);
  });
});
