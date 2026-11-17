import React, { memo, useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { SandpackPreview, SandpackProvider } from '@codesandbox/sandpack-react/unstyled';
import type {
  SandpackProviderProps,
  SandpackPreviewRef,
} from '@codesandbox/sandpack-react/unstyled';
import type { SandpackStartupConfig } from '~/utils/artifacts';
import type { ArtifactFiles } from '~/common';
import { sharedFiles, buildSandpackOptions } from '~/utils/artifacts';

export const ArtifactPreview = memo(function ({
  artifactId,
  files,
  fileKey,
  template,
  sharedProps,
  previewRef,
  currentCode,
  startupConfig,
}: {
  artifactId: string;
  files: ArtifactFiles;
  fileKey: string;
  template: SandpackProviderProps['template'];
  sharedProps: Partial<SandpackProviderProps>;
  previewRef: MutableRefObject<SandpackPreviewRef>;
  currentCode?: string;
  startupConfig?: SandpackStartupConfig;
}) {
  const artifactFiles = useMemo(() => {
    if (Object.keys(files).length === 0) {
      return files;
    }
    const code = currentCode ?? '';
    if (!code) {
      return files;
    }
    return {
      ...files,
      [fileKey]: { code },
    };
  }, [currentCode, files, fileKey]);

  const options: SandpackProviderProps['options'] = useMemo(
    () => buildSandpackOptions(template, startupConfig),
    [startupConfig, template],
  );

  const staticFrame = useRef<HTMLIFrameElement>(null);
  const staticURL =
    template === 'static' && startupConfig?.staticBundlerURL?.endsWith('/__csb_artifact')
      ? startupConfig.staticBundlerURL
      : undefined;
  const html = fileKey === 'index.html' && currentCode ? currentCode : files['index.html'];
  const script = '<script src="https://cdn.tailwindcss.com/3.4.17"></script>';
  const content = html
    ? /<head(?:\s[^>]*)?>/i.test(html)
      ? html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${script}`)
      : `${html}${script}`
    : '';
  const sendStaticContent = useCallback(() => {
    if (staticURL) {
      staticFrame.current?.contentWindow?.postMessage(
        { type: 'artifact-preview', content },
        new URL(staticURL).origin,
      );
    }
  }, [staticURL, content]);
  useEffect(() => {
    sendStaticContent();
  }, [sendStaticContent, artifactId]);

  if (staticURL) {
    return (
      <iframe
        key={artifactId}
        ref={staticFrame}
        src={`${staticURL}/${encodeURIComponent(artifactId)}`}
        title="Sandpack Preview"
        sandbox="allow-scripts allow-same-origin"
        data-artifact-path-preview=""
        className="h-full w-full border-0"
        onLoad={sendStaticContent}
      />
    );
  }

  if (Object.keys(artifactFiles).length === 0) {
    return null;
  }

  return (
    <SandpackProvider
      files={{ ...artifactFiles, ...sharedFiles }}
      options={options}
      {...sharedProps}
      template={template}
    >
      <SandpackPreview
        showOpenInCodeSandbox={false}
        showRefreshButton={false}
        tabIndex={0}
        ref={previewRef}
      />
    </SandpackProvider>
  );
});
