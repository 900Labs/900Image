export interface ToastMessage {
  id: string;
  type: 'info' | 'error' | 'success';
  message: string;
}

class ToastStore {
  toasts = $state<ToastMessage[]>([]);

  show(message: string, type: ToastMessage['type'] = 'info'): void {
    const id = Math.random().toString(36).slice(2);
    this.toasts = [...this.toasts, { id, type, message }];
    setTimeout(() => this.dismiss(id), 4000);
  }

  info(message: string): void {
    this.show(message, 'info');
  }

  error(message: string): void {
    this.show(message, 'error');
  }

  success(message: string): void {
    this.show(message, 'success');
  }

  dismiss(id: string): void {
    this.toasts = this.toasts.filter((t) => t.id !== id);
  }
}

export const toast = new ToastStore();
