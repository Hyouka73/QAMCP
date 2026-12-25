import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi, type TestContext } from 'vitest';
import { getHooks } from 'vitest/suite';

import { AuthorizedTestHost, createAuthorizedMcpServer, runCleanup, testHost } from './fixtures/authorized-host.js';

const thrownBy = (action: () => void): unknown => {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the cleanup to throw');
};
const fail = (error: unknown) => () => { throw error; };

/** Releases the real resource first, so the injected failure is the only one. */
function failAfterClosing(target: { close(): void }, error: Error) {
  const close = target.close.bind(target);
  return vi.spyOn(target, 'close').mockImplementation(() => { close(); throw error; });
}

describe('runCleanup', () => {
  it('does not throw when every step succeeds', () => {
    const step = vi.fn();
    expect(() => runCleanup([step, step])).not.toThrow();
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('runs the remaining steps and rethrows a single failure with its identity', () => {
    const error = new Error('only'), before = vi.fn(), after = vi.fn();
    expect(thrownBy(() => runCleanup([before, fail(error), after, after]))).toBe(error);
    expect(before).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(2);
  });

  it('reports several failures as an AggregateError with the original first', () => {
    const first = new Error('first'), second = new Error('second'), last = vi.fn();
    const thrown = thrownBy(() => runCleanup([fail(first), fail(second), last]));
    expect(thrown).toBeInstanceOf(AggregateError);
    const { errors } = thrown as AggregateError;
    expect(errors).toHaveLength(2);
    expect(errors[0]).toBe(first);
    expect(errors[1]).toBe(second);
    expect(last).toHaveBeenCalledTimes(1);
  });

  it('keeps the original first when a nested cleanup fails several times', () => {
    const [prior, a, b, c] = ['prior', 'a', 'b', 'c'].map(message => new Error(message));
    const thrown = thrownBy(() => runCleanup([() => runCleanup([fail(a), fail(b)]), fail(c)], [prior]));
    expect((thrown as AggregateError).errors).toEqual([prior, a, b, c]);
  });

  it('does not swallow a falsy thrown value', () => {
    expect(thrownBy(() => runCleanup([fail(undefined)]))).toBeUndefined();
  });
});

describe('AuthorizedTestHost.close', () => {
  it('finishes every step when the bootstrap fails, propagates it and is idempotent', () => {
    const host = new AuthorizedTestHost();
    const base = dirname(host.directory), error = new Error('bootstrap close failed');
    const bootstrapClose = failAfterClosing(host.bootstrap, error);
    const serviceClose = vi.spyOn(host.service, 'close');
    expect(existsSync(base)).toBe(true);

    expect(thrownBy(() => host.close())).toBe(error);
    expect(serviceClose).toHaveBeenCalled();
    expect(existsSync(base)).toBe(false);

    const serviceCalls = serviceClose.mock.calls.length;
    expect(() => host.close()).not.toThrow();
    expect(bootstrapClose).toHaveBeenCalledTimes(1);
    expect(serviceClose).toHaveBeenCalledTimes(serviceCalls);
  });
});

describe('module afterEach', () => {
  /** The hook the fixture registered on import: the same one that runs after every test. */
  const runFixtureHook = async (context: TestContext) => {
    const hooks = getHooks(context.task.file).afterEach;
    expect(hooks).toHaveLength(1);
    await hooks[0](context, context.task.file);
  };

  it('propagates a rejected server.close() with its identity', async context => {
    const server = createAuthorizedMcpServer();
    const error = new Error('server close failed'), close = server.close.bind(server);
    vi.spyOn(server, 'close').mockImplementation(async () => { await close(); throw error; });
    await expect(runFixtureHook(context)).rejects.toBe(error);
  });

  it('runs every step after several failures and leaves no state for the next test', async context => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'qap-cleanup-')));
    try {
      const directories = ['one', 'two'].map(name => join(parent, name));
      for (const directory of directories) new AuthorizedTestHost(directory).close();
      const applications = directories.map(directory => `${directory}.application`);
      expect(applications.map(existsSync)).toEqual([true, true]);

      const server = createAuthorizedMcpServer(), host = testHost();
      const serverError = new Error('server'), bootstrapError = new Error('bootstrap'), serviceError = new Error('service');
      const close = server.close.bind(server);
      const serverClose = vi.spyOn(server, 'close').mockImplementation(async () => { await close(); throw serverError; });
      failAfterClosing(host.bootstrap, bootstrapError);
      failAfterClosing(host.service, serviceError);

      const thrown = await runFixtureHook(context).then(() => undefined, (error: unknown) => error);
      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as AggregateError).errors).toEqual([serverError, bootstrapError, serviceError]);
      expect(existsSync(dirname(host.directory))).toBe(false);
      expect(applications.map(existsSync)).toEqual([false, false]);

      // Nothing is inherited: a second run has no work left and a new host is composed.
      await runFixtureHook(context);
      expect(serverClose).toHaveBeenCalledTimes(1);
      expect(testHost()).not.toBe(host);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
