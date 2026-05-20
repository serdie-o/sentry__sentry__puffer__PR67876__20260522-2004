import type {ReactElement} from 'react';

// eslint-disable-next-line no-restricted-imports -- SSR snapshot rendering needs direct theme access
import {lightTheme} from 'sentry/utils/theme/theme';

import {closeBrowser, takeSnapshot} from './snapshot';

const BREAKPOINT_WIDTHS = Object.fromEntries(
  Object.entries(lightTheme.breakpoints).map(([k, v]) => [k, parseInt(v, 10)])
) as Record<keyof typeof lightTheme.breakpoints, number>;

type BreakpointName = keyof typeof BREAKPOINT_WIDTHS;

type SnapshotViewport = BreakpointName | number | {width: number; height?: number};

interface SnapshotOptions {
  metadata?: Record<string, string>;
  viewport?: SnapshotViewport;
}

interface SnapshotDetails {
  displayName: string;
  fileSlug: string;
  group: string | null;
}

/**
 * Parses Jest's `currentTestName` to extract snapshot details.
 *
 * Jest joins describe blocks and test name with spaces, e.g.:
 *   "Button dark snapshot: default"
 *
 * We split on the " snapshot: " marker (added by snapshotTest) to separate:
 *   - group: the describe ancestry ("Button dark" -> "Button/dark")
 *   - displayName: the test name passed to it.snapshot ("default")
 *   - fileSlug: a path-safe filename combining both ("button/dark/default")
 */
function parseSnapshotDetails(testName: string, fallbackName: string): SnapshotDetails {
  const parts = testName.split(' snapshot: ');
  if (parts.length < 2) {
    return {
      displayName: fallbackName,
      fileSlug: fallbackName.toLowerCase(),
      group: null,
    };
  }

  const group = parts[0]!.trim().replace(/\s+/g, '/');
  const displayName = parts[1]!.trim();
  const fileSlug = `${group}/${displayName}`.replace(/\s+/g, '').toLowerCase();

  return {displayName, fileSlug, group};
}

function resolveViewport(input: SnapshotViewport): {
  label: string;
  width: number;
  height?: number;
} {
  if (typeof input === 'string') {
    const width = BREAKPOINT_WIDTHS[input];
    if (width <= 0) {
      throw new Error(
        `Breakpoint "${input}" resolves to ${width}px — too small for a snapshot`
      );
    }
    return {width, label: input};
  }
  if (typeof input === 'number') {
    const name = Object.entries(BREAKPOINT_WIDTHS).find(([, w]) => w === input)?.[0];
    return {width: input, label: name ?? `${input}w`};
  }
  const name = Object.entries(BREAKPOINT_WIDTHS).find(([, w]) => w === input.width)?.[0];
  return {width: input.width, height: input.height, label: name ?? `${input.width}w`};
}

function isSnapshotOptions(
  options: Record<string, string> | SnapshotOptions | undefined
): options is SnapshotOptions {
  if (!options) {
    return false;
  }
  return 'viewport' in options || 'metadata' in options;
}

function snapshotTest(
  name: string,
  renderFn: () => ReactElement,
  options?: Record<string, string> | SnapshotOptions
): void {
  const {metadata = {}, viewport: viewportInput} = isSnapshotOptions(options)
    ? options
    : {metadata: options ?? {}, viewport: undefined};

  const resolved = viewportInput ? resolveViewport(viewportInput) : undefined;

  const suffix = resolved ? ' @' + resolved.label : '';

  test('snapshot: ' + name + suffix, async () => {
    const {testPath, currentTestName} = expect.getState();
    if (!testPath) {
      throw new Error('Could not determine test file path');
    }

    const {
      displayName: rawDisplayName,
      fileSlug: rawFileSlug,
      group,
    } = parseSnapshotDetails(currentTestName ?? '', name);

    const viewportSuffix = resolved ? `@${resolved.label}` : '';
    const displayName = viewportSuffix
      ? rawDisplayName.replace(new RegExp(`\\s*${viewportSuffix}$`), '')
      : rawDisplayName;
    const fileSlug = viewportSuffix
      ? rawFileSlug.replace(new RegExp(`${viewportSuffix}$`, 'i'), '')
      : rawFileSlug;
    const finalFileSlug = resolved ? `${fileSlug}-${resolved.label}` : fileSlug;

    const finalMetadata = resolved
      ? {
          ...metadata,
          viewport_width: String(resolved.width),
          ...(resolved.height !== null && resolved.height !== undefined
            ? {viewport_height: String(resolved.height)}
            : {}),
        }
      : metadata;

    await takeSnapshot({
      fileSlug: finalFileSlug,
      displayName,
      renderFn,
      testFilePath: testPath,
      group,
      metadata: finalMetadata,
      viewport: resolved ? {width: resolved.width, height: resolved.height} : undefined,
    });
  });
}

snapshotTest.each = function snapshotEach<T>(table: T[]) {
  return (
    name: string,
    renderFn: (value: T) => ReactElement,
    optionsFn?: (value: T) => Record<string, string> | SnapshotOptions
  ) => {
    for (const value of table) {
      const testName = name.replace('%s', String(value));
      snapshotTest(testName, () => renderFn(value), optionsFn?.(value));
    }
  };
};

snapshotTest.breakpoints = function snapshotBreakpoints(
  breakpoints: BreakpointName[],
  name: string,
  renderFn: () => ReactElement,
  metadata: Record<string, string> = {}
): void {
  for (const bp of breakpoints) {
    snapshotTest(name, renderFn, {viewport: bp, metadata});
  }
};

afterAll(async () => {
  await closeBrowser();
});

test.snapshot = snapshotTest;

declare global {
  namespace jest {
    interface It {
      snapshot: typeof snapshotTest & {
        breakpoints: (
          breakpoints: BreakpointName[],
          name: string,
          renderFn: () => ReactElement,
          metadata?: Record<string, string>
        ) => void;
        each: <T>(
          table: T[]
        ) => (
          name: string,
          renderFn: (value: T) => ReactElement,
          optionsFn?: (value: T) => Record<string, string> | SnapshotOptions
        ) => void;
      };
    }
  }
}
