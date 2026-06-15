import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { Landing } from './landing';

vi.mock('axios', () => ({
  default: {
    post: vi.fn(),
    get: vi.fn(),
    isCancel: vi.fn(() => false),
  },
}));

const mockedAxios = axios as unknown as {
  post: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
};

function renderDeployPage(initialEntry = '/deploy') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Landing />
    </MemoryRouter>,
  );
}

describe('Landing deploy page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('disables submit until a URL is entered and transitions through deploy to success', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'abcd1234' } });
    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/status')) {
        return { data: { status: 'deployed' } };
      }
      if (url.endsWith('/logs')) {
        return { data: { logs: ['✦ Build completed successfully.'], nextIndex: 1 } };
      }
      return { data: {} };
    });

    renderDeployPage();

    const submitBtn = screen.getByRole('button', { name: /deploy now/i });
    expect(submitBtn).toBeDisabled();

    const input = screen.getByLabelText(/github repository url/i);
    fireEvent.change(input, { target: { value: 'https://github.com/user/app.git' } });
    expect(submitBtn).toBeEnabled();

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.getByText('Deployment Success')).toBeInTheDocument();
    });
    expect(screen.getByText(/Build completed successfully\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /visit production website/i })).toHaveAttribute(
      'href',
      'http://abcd1234.localhost:3001/',
    );
  });

  it('shows error alert when build status becomes failed', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'fail1234' } });
    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/status')) {
        return { data: { status: 'failed' } };
      }
      if (url.endsWith('/logs')) {
        return { data: { logs: ['✖ Deployment failed: exit code 1'], nextIndex: 1 } };
      }
      return { data: {} };
    });

    renderDeployPage();

    fireEvent.change(screen.getByPlaceholderText('https://github.com/username/repo'), {
      target: { value: 'https://github.com/user/broken.git' },
    });
    fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Build failed\. Check the status log below for details\./,
      );
    });
  });

  it('resumes polling on mount when ?id= is present in the URL', async () => {
    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/status')) {
        return { data: { status: 'deployed' } };
      }
      if (url.endsWith('/logs')) {
        return { data: { logs: ['✦ Resumed log line'], nextIndex: 1 } };
      }
      return { data: {} };
    });

    renderDeployPage('/deploy?id=efgh5678');

    await waitFor(() => {
      expect(screen.getByText('Deployment Success')).toBeInTheDocument();
    });
    expect(screen.getByText(/Resumed log line/)).toBeInTheDocument();
    expect(screen.getByText(/\$ outpost deploy --id efgh5678/)).toBeInTheDocument();
  });

  it('handles unknown status and API POST errors and resets on input change', async () => {
    mockedAxios.post.mockRejectedValueOnce({
      response: { data: { error: 'Invalid git URL' } },
    });

    renderDeployPage();

    const input = screen.getByPlaceholderText('https://github.com/username/repo');
    fireEvent.change(input, { target: { value: 'https://invalid.example/repo' } });
    fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Invalid git URL/);
    });

    fireEvent.change(input, { target: { value: 'https://github.com/user/valid.git' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'unkn1234' } });
    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/status')) return { data: { status: 'unknown' } };
      if (url.endsWith('/logs')) return { data: { logs: [], nextIndex: 0 } };
      return { data: {} };
    });

    fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Deployment job was not found or expired/,
      );
    });
  });

  it('stops polling and shows error after consecutive poll failures', async () => {
    vi.useFakeTimers();
    try {
      mockedAxios.post.mockResolvedValueOnce({ data: { id: 'poll1234' } });
      mockedAxios.get.mockRejectedValue(new Error('Network Error'));

      renderDeployPage();

      fireEvent.change(screen.getByLabelText(/github repository url/i), {
        target: { value: 'https://github.com/user/app.git' },
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));
        await Promise.resolve();
      });

      expect(mockedAxios.post).toHaveBeenCalledTimes(1);

      for (let i = 0; i < 5; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
      }

      expect(screen.getByRole('alert')).toHaveTextContent(
        /Lost connection to the API while checking deployment status\./,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows cancelling an in-progress deployment and resetting after success', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'live1234' } });
    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/status')) return { data: { status: 'building' } };
      if (url.endsWith('/logs')) return { data: { logs: [], nextIndex: 0 } };
      return { data: {} };
    });

    renderDeployPage();

    const input = screen.getByLabelText(/github repository url/i);
    fireEvent.change(input, { target: { value: 'https://github.com/user/app.git' } });
    fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /cancel & reset/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /cancel & reset/i }));
    expect(screen.queryByRole('button', { name: /cancel & reset/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /deploy now/i })).toBeEnabled();

    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'done1234' } });
    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/status')) return { data: { status: 'deployed' } };
      if (url.endsWith('/logs')) return { data: { logs: ['✓ Done'], nextIndex: 1 } };
      return { data: {} };
    });

    fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));
    await waitFor(() => {
      expect(screen.getByText('Deployment Success')).toBeInTheDocument();
    });

    fireEvent.change(input, { target: { value: 'https://github.com/user/next.git' } });
    await waitFor(
      () => {
        expect(screen.queryByText('Deployment Success')).not.toBeInTheDocument();
      },
      { timeout: 5000 },
    );
  }, 10000);

  it('resets deployment state when ?id= is removed via navigation', async () => {
    mockedAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/status')) return { data: { status: 'deployed' } };
      if (url.endsWith('/logs')) return { data: { logs: ['✓ Done'], nextIndex: 1 } };
      return { data: {} };
    });

    function Wrapper() {
      const navigate = useNavigate();
      return (
        <>
          <button type="button" onClick={() => navigate('/deploy')}>
            Back to Clean Deploy
          </button>
          <Landing />
        </>
      );
    }

    render(
      <MemoryRouter initialEntries={['/deploy?id=efgh5678']}>
        <Wrapper />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Deployment Success')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /back to clean deploy/i }));
    await waitFor(
      () => {
        expect(screen.queryByText('Deployment Success')).not.toBeInTheDocument();
      },
      { timeout: 3000 },
    );
  });

  it('ignores invalid ?id= query params and rejects invalid server deployment IDs', async () => {
    renderDeployPage('/deploy?id=invalid');
    expect(mockedAxios.get).not.toHaveBeenCalled();

    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'BAD_ID' } });
    fireEvent.change(screen.getByLabelText(/github repository url/i), {
      target: { value: 'https://github.com/user/app.git' },
    });
    fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Received an invalid deployment ID from the server\./,
      );
    });
  });

  it('ignores duplicate form submission while a deployment is already in progress', async () => {
    let resolvePost!: (val: unknown) => void;
    mockedAxios.post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        }),
    );

    renderDeployPage();

    const input = screen.getByLabelText(/github repository url/i);
    fireEvent.change(input, { target: { value: 'https://github.com/user/app.git' } });

    const form = input.closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolvePost({ data: { id: 'dup12345' } });
      await Promise.resolve();
    });
  });

  it('cancels an in-flight POST /deploy cleanly without showing an error alert', async () => {
    let rejectPost!: (err: unknown) => void;
    mockedAxios.post.mockImplementationOnce(
      (_url: string, _body: unknown, config?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          rejectPost = reject;
          config?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('canceled'), { name: 'CanceledError' }));
          });
        }),
    );
    (axios.isCancel as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(
      (err: unknown) => (err as { name?: string })?.name === 'CanceledError',
    );

    renderDeployPage();

    const input = screen.getByLabelText(/github repository url/i);
    fireEvent.change(input, { target: { value: 'https://github.com/user/app.git' } });
    fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));

    const cancelBtn = await screen.findByRole('button', { name: /cancel & reset/i });
    fireEvent.click(cancelBtn);

    await act(async () => {
      await Promise.resolve();
      void rejectPost;
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /deploy now/i })).toBeEnabled();
  });

  it('submits optional build settings and env vars without leaking internal row IDs', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'cfg12345' } });
    mockedAxios.get.mockImplementation((url: string) => {
      if (url.endsWith('/status')) return Promise.resolve({ data: { status: 'deployed' } });
      return Promise.resolve({ data: { logs: [], nextIndex: 0 } });
    });

    renderDeployPage();

    fireEvent.click(screen.getByRole('button', { name: /build & environment settings/i }));
    fireEvent.change(screen.getByLabelText(/install command/i), { target: { value: 'npm ci' } });
    fireEvent.change(screen.getByLabelText(/build command/i), {
      target: { value: 'npm run build' },
    });
    fireEvent.change(screen.getByLabelText(/output directory/i), { target: { value: 'dist' } });

    fireEvent.click(screen.getByRole('button', { name: /\+ add/i }));
    fireEvent.change(screen.getByLabelText('Env key 1'), { target: { value: 'VITE_API' } });
    fireEvent.change(screen.getByLabelText('Env value 1'), { target: { value: 'secret' } });

    fireEvent.change(screen.getByLabelText(/github repository url/i), {
      target: { value: 'https://github.com/user/app.git' },
    });
    fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));

    await waitFor(() => {
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'http://localhost:3000/deploy',
        {
          repoURL: 'https://github.com/user/app.git',
          installCommand: 'npm ci',
          buildCommand: 'npm run build',
          outputDir: 'dist',
          envVars: [{ key: 'VITE_API', value: 'secret' }],
        },
        expect.any(Object),
      );
    });
  });

  it('shows checking status instead of deploying while loading ?id= on mount', async () => {
    let resolveStatus!: (val: unknown) => void;
    mockedAxios.get.mockImplementation((url: string) => {
      if (url.endsWith('/status')) {
        return new Promise((resolve) => {
          resolveStatus = resolve;
        });
      }
      return Promise.resolve({ data: { logs: [], nextIndex: 0 } });
    });

    renderDeployPage('/deploy?id=view1234');

    expect(screen.getByRole('button', { name: /checking status/i })).toBeDisabled();
    expect(screen.getByText(/fetching deployment status & logs/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancel & reset/i })).not.toBeInTheDocument();

    await act(async () => {
      resolveStatus({ data: { status: 'deployed' } });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText(/deployment success/i)).toBeInTheDocument();
    });
  });

  it('parses uploaded .env files and merges env vars into POST /deploy', async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'env12345' } });
    mockedAxios.get.mockImplementation((url: string) => {
      if (url.endsWith('/status')) return Promise.resolve({ data: { status: 'deployed' } });
      return Promise.resolve({ data: { logs: [], nextIndex: 0 } });
    });

    renderDeployPage();

    fireEvent.click(screen.getByRole('button', { name: /build & environment settings/i }));
    const fileInput = screen.getByLabelText(/upload \.env/i) as HTMLInputElement;
    const envFile = {
      text: async () => 'API_URL=https://api.example.com\nSECRET="s3cr3t"\n',
    } as unknown as File;
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [envFile] } });
      await Promise.resolve();
    });

    expect(screen.getByText('Environment Variables (2)')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/github repository url/i), {
      target: { value: 'https://github.com/user/app.git' },
    });
    fireEvent.click(screen.getByRole('button', { name: /deploy now/i }));

    await waitFor(() => {
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'http://localhost:3000/deploy',
        {
          repoURL: 'https://github.com/user/app.git',
          envVars: [
            { key: 'API_URL', value: 'https://api.example.com' },
            { key: 'SECRET', value: 's3cr3t' },
          ],
        },
        expect.any(Object),
      );
    });
  });
});
