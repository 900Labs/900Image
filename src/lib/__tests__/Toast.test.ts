import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import Toast from '../components/Toast.svelte';
import { toast } from '../stores/toast.svelte';

describe('Toast component', () => {
  beforeEach(() => {
    toast.toasts = [];
  });

  it('renders nothing when no toasts', () => {
    const { container } = render(Toast);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('renders a toast message', () => {
    toast.info('Test message');
    render(Toast);
    expect(screen.getByText('Test message')).toBeInTheDocument();
  });

  it('renders error toast with correct styling', () => {
    toast.error('Something went wrong');
    render(Toast);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('bg-red-600');
  });

  it('renders success toast with correct styling', () => {
    toast.success('Saved successfully');
    render(Toast);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('bg-green-600');
  });

  it('dismisses toast on button click', async () => {
    toast.info('Dismiss me');
    render(Toast);
    expect(toast.toasts).toHaveLength(1);
    const dismissBtn = screen.getByLabelText('Dismiss notification');
    await fireEvent.click(dismissBtn);
    expect(toast.toasts).toHaveLength(0);
  });

  it('renders multiple toasts', () => {
    toast.info('First');
    toast.error('Second');
    toast.success('Third');
    render(Toast);
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(3);
  });
});
