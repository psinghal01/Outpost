import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import axios from 'axios';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Dashboard } from './Dashboard';
import { parseDotEnv } from '../utils/envParser';

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
}));

const mockedAxios = axios as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
};

describe('parseDotEnv', () => {
  it('parses comments, export prefixes, quotes, and deduplicates keys', () => {
    const parsed = parseDotEnv(
      [
        '# comment',
        'API_URL=https://api.example.com',
        'export SECRET="hello world"',
        "SINGLE='abc=123'",
        'API_URL=https://v2.example.com # inline comment',
      ].join('\r\n'),
    );
    expect(parsed).toEqual([
      { key: 'API_URL', value: 'https://v2.example.com' },
      { key: 'SECRET', value: 'hello world' },
      { key: 'SINGLE', value: 'abc=123' },
    ]);
  });
});

describe('Dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists deployments, filters by status/search, and deletes a deployment', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        deployments: [
          {
            id: 'abcd1234',
            repoUrl: 'https://github.com/user/alpha.git',
            deployedUrl: 'http://abcd1234.localhost:3001/',
            status: 'deployed',
            installCommand: 'npm ci',
            buildCommand: 'npm run build',
            outputDir: 'dist',
            envKeys: ['API_KEY'],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:01:00.000Z',
          },
          {
            id: 'fail5678',
            repoUrl: 'https://github.com/user/beta.git',
            deployedUrl: 'http://fail5678.localhost:3001/',
            status: 'failed',
            installCommand: null,
            buildCommand: null,
            outputDir: null,
            envKeys: [],
            createdAt: '2026-01-02T00:00:00.000Z',
            updatedAt: '2026-01-02T00:01:00.000Z',
          },
        ],
      },
    });
    mockedAxios.delete.mockResolvedValueOnce({ data: { deleted: true } });

    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('https://github.com/user/alpha.git')).toBeInTheDocument();
    });
    expect(screen.getByText('1 env var')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/filter deployments/i), {
      target: { value: 'beta' },
    });
    expect(screen.queryByText('https://github.com/user/alpha.git')).not.toBeInTheDocument();
    expect(screen.getByText('https://github.com/user/beta.git')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/filter deployments/i), { target: { value: '' } });

    const confirmSpy = vi.spyOn(window, 'confirm');
    confirmSpy.mockReturnValueOnce(false);
    const deleteButtons = screen.getAllByRole('button', { name: /delete/i });
    fireEvent.click(deleteButtons[0]!);
    expect(mockedAxios.delete).not.toHaveBeenCalled();

    confirmSpy.mockReturnValueOnce(true);
    fireEvent.click(deleteButtons[0]!);

    await waitFor(() => {
      expect(mockedAxios.delete).toHaveBeenCalledWith('http://localhost:3000/deployments/abcd1234');
      expect(screen.queryByText('https://github.com/user/alpha.git')).not.toBeInTheDocument();
    });
    confirmSpy.mockRestore();
  });

  it('filters by status dropdown, refreshes list, and shows empty state', async () => {
    mockedAxios.get
      .mockResolvedValueOnce({
        data: {
          deployments: [
            {
              id: 'abcd1234',
              repoUrl: 'https://github.com/user/alpha.git',
              deployedUrl: 'http://abcd1234.localhost:3001/',
              status: 'deployed',
              installCommand: null,
              buildCommand: null,
              outputDir: null,
              envKeys: [],
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:01:00.000Z',
            },
          ],
        },
      })
      .mockResolvedValueOnce({ data: { deployments: [] } });

    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('https://github.com/user/alpha.git')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/filter by status/i), { target: { value: 'failed' } });
    expect(screen.getByText(/no deployments match your filter/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    await waitFor(() => {
      expect(screen.getByText(/no deployments found yet/i)).toBeInTheDocument();
    });
  });

  it('redeploys a deployment and displays API errors on failure', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: {
        deployments: [
          {
            id: 'abcd1234',
            repoUrl: 'https://github.com/user/alpha.git',
            deployedUrl: 'http://abcd1234.localhost:3001/',
            status: 'deployed',
            installCommand: null,
            buildCommand: null,
            outputDir: null,
            envKeys: [],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:01:00.000Z',
          },
        ],
      },
    });
    mockedAxios.post.mockRejectedValueOnce({
      response: { data: { error: 'Redeploy rejected' } },
    });

    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('https://github.com/user/alpha.git')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /redeploy/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Redeploy rejected');
    });

    mockedAxios.post.mockResolvedValueOnce({ data: { id: 'redep999' } });
    fireEvent.click(screen.getByRole('button', { name: /redeploy/i }));
    await waitFor(() => {
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'http://localhost:3000/deployments/abcd1234/redeploy',
      );
    });
  });
});
