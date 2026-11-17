import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { SandpackPreviewRef } from '@codesandbox/sandpack-react/unstyled';
import { ArtifactPreview } from './ArtifactPreview';

jest.mock('@codesandbox/sandpack-react/unstyled', () => ({
  SandpackProvider: () => null,
  SandpackPreview: () => null,
}));

it('loads the selected HTML artifact on its own path and sends only its current content', () => {
  const previewRef = { current: Object.create(null) as SandpackPreviewRef };
  const props = {
    fileKey: 'index.html',
    template: 'static' as const,
    sharedProps: {},
    previewRef,
    startupConfig: { staticBundlerURL: 'https://media-ai.bpbatam.go.id/__csb_artifact' },
  };
  const { rerender } = render(
    <ArtifactPreview {...props} artifactId="first" files={{ 'index.html': '<!doctype html><html><head></head><body><h1>First</h1></body></html>' }} />,
  );
  const first = screen.getByTitle('Sandpack Preview') as HTMLIFrameElement;
  expect(first.src).toBe('https://media-ai.bpbatam.go.id/__csb_artifact/first');
  expect(first.getAttribute('sandbox')).toContain('allow-scripts');
  const sendFirst = jest.spyOn(first.contentWindow!, 'postMessage');
  fireEvent.load(first);
  expect(sendFirst).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'artifact-preview', content: expect.stringContaining('First') }),
    'https://media-ai.bpbatam.go.id',
  );
  const sent = sendFirst.mock.calls.at(-1)?.[0] as { content: string };
  expect(sent.content).toMatch(/^<!doctype html><html><head><script/);

  rerender(<ArtifactPreview {...props} artifactId="second" files={{ 'index.html': '<h1>Second</h1>' }} />);
  const second = screen.getByTitle('Sandpack Preview') as HTMLIFrameElement;
  expect(second).not.toBe(first);
  expect(second.src).toBe('https://media-ai.bpbatam.go.id/__csb_artifact/second');
  const sendSecond = jest.spyOn(second.contentWindow!, 'postMessage');
  fireEvent.load(second);
  expect(sendSecond).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: 'artifact-preview', content: expect.stringContaining('Second') }),
    'https://media-ai.bpbatam.go.id',
  );
});
