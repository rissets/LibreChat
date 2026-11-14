import type {
  TPreset,
  TConversation,
  EModelEndpoint,
  TEndpointsConfig,
} from 'librechat-data-provider';
import { getLocalStorageItems } from './localStorage';
import { mapEndpoints } from './endpoints';

type TConvoSetup = Partial<TPreset> | Partial<TConversation>;

type TDefaultEndpoint = {
  convoSetup: TConvoSetup;
  endpointsConfig: TEndpointsConfig;
  models?: Record<string, string[]>;
};

const getEndpointFromSetup = (
  convoSetup: TConvoSetup | null,
  endpointsConfig: TEndpointsConfig,
): EModelEndpoint | null => {
  let { endpoint: targetEndpoint = '' } = convoSetup || {};
  targetEndpoint = targetEndpoint ?? '';
  if (targetEndpoint && endpointsConfig?.[targetEndpoint]) {
    return targetEndpoint as EModelEndpoint;
  } else if (targetEndpoint) {
    console.warn(`Illegal target endpoint ${targetEndpoint}`, endpointsConfig);
  }
  return null;
};

const getEndpointFromLocalStorage = (
  endpointsConfig: TEndpointsConfig,
  models?: Record<string, string[]>,
) => {
  try {
    const { lastConversationSetup } = getLocalStorageItems();
    const { endpoint } = lastConversationSetup ?? { endpoint: null };
    if (
      models &&
      endpoint &&
      !(models[endpoint]?.length) &&
      !lastConversationSetup?.model &&
      !lastConversationSetup?.agent_id &&
      !lastConversationSetup?.assistant_id &&
      !lastConversationSetup?.spec
    ) {
      return null;
    }
    const isDefaultConfig = Object.values(endpointsConfig ?? {}).every((value) => !value);

    if (isDefaultConfig && endpoint) {
      return endpoint;
    }

    if (isDefaultConfig && endpoint) {
      return endpoint;
    }

    return endpoint && endpointsConfig?.[endpoint] != null ? endpoint : null;
  } catch (error) {
    console.error(error);
    return null;
  }
};

const getDefinedEndpoint = (endpointsConfig: TEndpointsConfig, models?: Record<string, string[]>) => {
  const endpoints = mapEndpoints(endpointsConfig);
  return (
    (models && endpoints.find((e) => (models[e]?.length ?? 0) > 0)) ||
    endpoints.find((e) => Object.hasOwn(endpointsConfig ?? {}, e))
  );
};

const getDefaultEndpoint = ({
  convoSetup,
  endpointsConfig,
  models,
}: TDefaultEndpoint): EModelEndpoint | undefined => {
  return (
    getEndpointFromSetup(convoSetup, endpointsConfig) ||
    getEndpointFromLocalStorage(endpointsConfig, models) ||
    getDefinedEndpoint(endpointsConfig, models)
  );
};

export default getDefaultEndpoint;
