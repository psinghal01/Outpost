import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import App from './App';
import LandingFAQ from './components/landing/LandingFAQ';
import LandingNav from './components/landing/LandingNav';
import { CanvasErrorBoundary } from './components/landing/LandingHelpers';

vi.mock('motion/react', async () => {
  const actual = await vi.importActual<typeof import('motion/react')>('motion/react');
  return {
    ...actual,
    useInView: () => true,
  };
});

describe('Landing UI components', () => {
  it('toggles FAQ accordion items on click', async () => {
    render(<LandingFAQ />);

    const question = screen.getByText('What frontend frameworks does Outpost support?');
    expect(screen.queryByText(/supports any framework/i)).not.toBeInTheDocument();

    fireEvent.click(question);
    expect(screen.getByText(/supports any framework/i)).toBeInTheDocument();

    fireEvent.click(question);
    await waitFor(() => {
      expect(screen.queryByText(/supports any framework/i)).not.toBeInTheDocument();
    });
  });

  it('toggles mobile navigation drawer on button click', () => {
    render(
      <MemoryRouter>
        <LandingNav />
      </MemoryRouter>,
    );

    const openBtn = screen.getByLabelText(/open navigation menu/i);
    fireEvent.click(openBtn);
    expect(screen.getByLabelText(/close navigation menu/i)).toBeInTheDocument();
  });

  it('routes /deploy to the deploy page and unknown paths to the landing page', () => {
    window.history.pushState({}, '', '/deploy');
    const { unmount } = render(<App />);
    expect(screen.getByRole('heading', { name: /deploy repository/i })).toBeInTheDocument();
    unmount();

    window.history.pushState({}, '', '/non-existent-route');
    render(<App />);
    expect(screen.getByRole('heading', { name: /deploy frontend apps/i })).toBeInTheDocument();
    window.history.pushState({}, '', '/');
  });

  it('scrolls to target section when navigating with a URL hash', () => {
    const scrollIntoView = vi.fn();
    const el = document.createElement('div');
    el.id = 'features';
    el.scrollIntoView = scrollIntoView;
    document.body.appendChild(el);

    try {
      window.history.pushState({}, '', '/#features');
      render(<App />);
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth' });
    } finally {
      document.body.removeChild(el);
      window.history.pushState({}, '', '/');
    }
  });

  it('catches WebGL/canvas errors cleanly in CanvasErrorBoundary', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    function Boom(): never {
      throw new Error('WebGL not supported');
    }
    try {
      render(
        <div>
          <span>Page still works</span>
          <CanvasErrorBoundary>
            <Boom />
          </CanvasErrorBoundary>
        </div>,
      );
      expect(screen.getByText('Page still works')).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });
});
