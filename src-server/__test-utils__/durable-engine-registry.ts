/**
 * The engine registry for the durable conformance suite
 * (`runtime/agents/__tests__/durable-agent-conformance.test.ts`).
 *
 * Each entry turns seam-level inputs (a scripted `LanguageModelV3`, `ITool`s
 * and Station's `IAgentHooks`) into an agent driven by that engine's real
 * tool loop, wrapping the model the way the engine's managed model factory
 * does for a durable turn. Engine-specific construction lives only here: the
 * suite iterates `durableEngines` and asserts on what the seam exposes, so
 * adding an engine is one entry, and retiring one removes one.
 */
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { durableLanguageModel } from '@kontourai/agent-runtime';
import { VercelModel } from '@strands-agents/sdk/models/vercel';
import { createTool, ToolDeniedError } from '@voltagent/core';
import { z } from 'zod';
import { AiSdkFramework } from '../runtime/frameworks/ai-sdk-adapter.js';
import { StrandsFramework } from '../runtime/frameworks/strands-adapter.js';
import { durableStrandsModel } from '../runtime/frameworks/strands-durable-model.js';
import { VoltAgentFramework } from '../runtime/frameworks/voltagent-adapter.js';
import type { IAgent, IAgentFramework, ITool } from '../runtime/types.js';

/** `createTempAgent`'s seam options, minus the engine-wrapped model. */
type DurableEngineAgentOptions = Omit<
  Parameters<IAgentFramework['createTempAgent']>[0],
  'model'
>;

/** One engine bound to one scripted model, wrapped once per fixture. */
interface BoundDurableEngine {
  createAgent(options: DurableEngineAgentOptions): Promise<IAgent>;
}

/**
 * A tool the engine cannot decorate with the durable tool port, and the error
 * its durable entry must refuse it with before any model dispatch.
 */
interface UndecoratableDurableTool {
  tool: ITool;
  refusal: abstract new (...args: never[]) => Error;
}

export interface DurableEngine {
  /** The engine's `runtime` setting value. */
  readonly id: string;
  bind(model: LanguageModelV3): BoundDurableEngine;
  /**
   * Engine-specific expectation: present only for an engine that accepts a
   * native tool whose body it may fail to decorate. Engines that wrap every
   * `ITool` in their own callback omit it; such a tool cannot exist there.
   */
  undecoratableTool?(execute: () => Promise<unknown>): UndecoratableDurableTool;
}

export const durableEngines: readonly DurableEngine[] = [
  {
    id: 'voltagent',
    // The VoltAgent adapter journals a raw AI SDK model itself
    // (`stationVoltModel`), so the scripted model passes through unwrapped.
    bind: (model) => ({
      createAgent: (options) =>
        new VoltAgentFramework().createTempAgent({ ...options, model }),
    }),
    // A native VoltAgent `Tool` passes through the adapter unwrapped; frozen,
    // its `execute` cannot be decorated with the durable port.
    undecoratableTool: (execute) => ({
      tool: Object.freeze(
        Object.assign(
          createTool({
            name: 'probe',
            description: 'Probe',
            parameters: z.object({}),
            execute,
          }),
          { execute },
        ),
      ),
      refusal: ToolDeniedError,
    }),
  },
  {
    id: 'strands',
    // Mirrors `createStrandsManagedModel` for an AI SDK provider: the provider
    // layer journals inside `VercelModel`, and `durableStrandsModel` binds the
    // Strands model stream to the turn.
    bind: (raw) => {
      const model = durableStrandsModel(
        new VercelModel({
          provider: durableLanguageModel(raw, { layer: 'provider' }),
        }),
        'scripted/1',
      );
      return {
        createAgent: (options) =>
          new StrandsFramework().createTempAgent({ ...options, model }),
      };
    },
    // Every Strands tool is a `FunctionTool` whose callback Station owns, so
    // no `ITool` escapes durable decoration.
  },
  {
    id: 'ai-sdk',
    // The adapter journals a raw AI SDK model itself, as VoltAgent's does.
    bind: (model) => ({
      createAgent: (options) =>
        new AiSdkFramework().createTempAgent({ ...options, model }),
    }),
    // Every `ITool` is wrapped in a Station `tool()`, so no undecoratable
    // tool exists on this engine.
  },
];
