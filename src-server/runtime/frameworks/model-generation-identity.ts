import { createHash } from 'node:crypto';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { currentAuthorizedTurnCorrelation } from '../conversation/authorized-turn-correlation.js';
import type { InvocationContext } from '../types.js';

export interface Binding {
  connectionId: string;
  modelId: string;
  providerType: string;
  configurationDigest?: string;
}
export const modelConnectionConfigurationDigest = (connection: object) =>
  createHash('sha256').update(JSON.stringify(connection)).digest('hex');

export function modelConnectionBinding(
  connection: ProviderConnectionConfig,
  modelId: string,
): Binding {
  return {
    connectionId: connection.id,
    modelId,
    providerType: connection.type,
    configurationDigest: modelConnectionConfigurationDigest(connection),
  };
}

interface RawIdentity {
  id?: string;
  modelId?: string;
  binding?: Binding;
}
const responseBinding = Symbol('model-response-binding');
const routedModels = new WeakSet<object>();

export function bindRoutedModel<T extends object>(model: T): T {
  routedModels.add(model);
  return model;
}

export function bindRoutedModelResponse<T extends object>(
  result: T,
  binding: Binding,
): T {
  return { ...result, [responseBinding]: binding };
}
const bindings = new WeakMap<
  object,
  { binding: Binding; calls: Map<string, RawIdentity> }
>();
const coordinate = (account: string, session: string, turn: string) =>
  JSON.stringify([account, session, turn]);
export function inheritDirectModelIdentity<T extends object>(
  model: object,
  wrapper: T,
): T {
  const observed = bindings.get(model);
  if (observed) bindings.set(wrapper, observed);
  if (routedModels.has(model)) routedModels.add(wrapper);
  return wrapper;
}
export function directModelImplementationBinding(
  model: object,
): Readonly<Binding> | undefined {
  const binding = bindings.get(model)?.binding;
  return binding ? Object.freeze({ ...binding }) : undefined;
}
const text = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length <= 512
    ? value
    : undefined;

/** Preserve raw provider-adapter response identity before AI SDK can fill model/id defaults. */
export function observeDirectModelIdentity<T extends object>(
  model: T,
  binding: Binding,
): T {
  const calls = new Map<string, RawIdentity>();
  const begin = () => {
    const current = currentAuthorizedTurnCorrelation();
    if (!current) return undefined;
    const key = coordinate(
        current.accountId,
        current.sessionId,
        current.turnId,
      ),
      identity: RawIdentity = {};
    calls.delete(key);
    calls.set(key, identity);
    if (calls.size > 128) calls.delete(calls.keys().next().value!);
    return { key, identity };
  };
  const record = (call: ReturnType<typeof begin>, value: unknown) => {
    if (
      !call ||
      calls.get(call.key) !== call.identity ||
      !value ||
      typeof value !== 'object'
    )
      return;
    const response = value as { id?: unknown; modelId?: unknown };
    call.identity.id = text(response.id);
    call.identity.modelId = text(response.modelId);
  };
  const recordBinding = (
    call: ReturnType<typeof begin>,
    result: {
      [responseBinding]?: Binding;
    },
  ) => {
    if (call)
      call.identity.binding = routedModels.has(model)
        ? result[responseBinding]
        : binding;
  };
  const proxy = new Proxy(model, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === 'doGenerate' && typeof value === 'function')
        return async (...args: unknown[]) => {
          const call = begin();
          const result = await value.apply(target, args);
          recordBinding(call, result);
          record(call, result.response);
          return result;
        };
      if (key === 'doStream' && typeof value === 'function')
        return async (...args: unknown[]) => {
          const call = begin(),
            result = await value.apply(target, args);
          recordBinding(call, result);
          if (!result.stream?.pipeThrough) return result;
          return {
            ...result,
            stream: result.stream.pipeThrough(
              new TransformStream({
                transform(chunk, controller) {
                  if (chunk?.type === 'response-metadata') record(call, chunk);
                  controller.enqueue(chunk);
                },
              }),
            ),
          };
        };
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  bindings.set(proxy, { binding, calls });
  return proxy;
}
export function modelGenerationIdentity(
  model: unknown,
  invocation: InvocationContext,
  response: unknown,
): {
  modelIdentitySource: 'provider-response' | 'runtime-model';
  connectionId?: string;
  connectionConfigurationDigest?: string;
} {
  const unknown = { modelIdentitySource: 'runtime-model' as const };
  if (
    !model ||
    typeof model !== 'object' ||
    !invocation.principalId ||
    !invocation.sessionId ||
    !invocation.turnId ||
    !response ||
    typeof response !== 'object'
  )
    return unknown;
  const observed = bindings.get(model);
  if (!observed) return unknown;
  const raw = observed.calls.get(
    coordinate(invocation.principalId, invocation.sessionId, invocation.turnId),
  );
  const completed = response as { id?: unknown; modelId?: unknown };
  if (
    !raw?.id ||
    !raw.modelId ||
    raw.id !== completed.id ||
    raw.modelId !== completed.modelId
  )
    return unknown;
  const actual = raw.binding;
  if (!actual || actual.providerType === 'bedrock') return unknown;
  return {
    modelIdentitySource: 'provider-response',
    ...(actual.modelId === raw.modelId && actual.configurationDigest
      ? {
          connectionId: actual.connectionId,
          connectionConfigurationDigest: actual.configurationDigest,
        }
      : {}),
  };
}
