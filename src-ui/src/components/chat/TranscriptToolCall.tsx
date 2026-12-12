import type { ComponentProps } from 'react';
import { ToolCallDisplay } from './ToolCallDisplay';

type TranscriptToolCallOptions = Omit<
  ComponentProps<typeof ToolCallDisplay>,
  'toolCall'
>;

export function renderTranscriptToolCall(
  toolCall: ComponentProps<typeof ToolCallDisplay>['toolCall'],
  index: number,
  options: TranscriptToolCallOptions,
) {
  return <ToolCallDisplay key={index} toolCall={toolCall} {...options} />;
}
