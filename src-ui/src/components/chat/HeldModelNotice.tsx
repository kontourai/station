import { MODEL_PROVIDER_AMBIGUOUS_ACTION } from '@kontourai/station-contracts/model-provider-ambiguous';
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { nearestModel } from '@kontourai/station-shared/model-names';
import { useId, useState } from 'react';
import { goneModelText, silentConnectionText } from '../../utils/model-hold';
import {
  modelIdentityLabel,
  modelOptionLabel,
  type SelectableModel,
} from '../../utils/modelCapabilities';
import { Button } from '../Button';
import { InlineLink } from '../InlineLink';
import { WarningGlyph } from '../icons/Glyph';

/** What can answer in place of a model that is gone. */
export const modelsInsteadOf = (
  gone: string,
  models: readonly SelectableModel[],
) =>
  models.filter(
    (model) =>
      !model.unlisted && model.available !== false && model.id !== gone,
  );

/**
 * The engine no longer offers the model the first waiting message asks for,
 * so Station sent nothing. The person who queued it picks another one here;
 * anyone else reads why nothing goes on.
 */
export function HeldModelNotice({
  entry,
  waiting,
  models,
  busy,
  onChoose,
}: {
  entry: ConversationInboxEntry & { heldModel: string };
  /** This person's messages waiting, the held one included. */
  waiting: number;
  models: readonly SelectableModel[];
  busy?: boolean;
  onChoose?: (model: string, all: boolean) => void;
}) {
  const group = useId();
  const offered = modelsInsteadOf(entry.heldModel, models);
  const suggested = nearestModel(offered, entry.heldModel);
  const [picked, setPicked] = useState<string>();
  const model = offered.some(({ id }) => id === picked)
    ? picked
    : suggested?.id;
  const answer =
    entry.ownedByCaller && onChoose && suggested && model
      ? onChoose
      : undefined;
  const name = modelIdentityLabel(entry.heldModel);
  const gone = goneModelText(name);
  return (
    <fieldset className="held-model" disabled={busy}>
      <legend>
        <WarningGlyph />
        <span>{answer ? `${gone} Which model should answer?` : gone}</span>
      </legend>
      {entry.ownedByCaller && !offered.length && (
        <p>
          {`No other model is available now. Your messages go by themselves when ${name} is back.`}{' '}
          <InlineLink to={MODEL_PROVIDER_AMBIGUOUS_ACTION.href}>
            {MODEL_PROVIDER_AMBIGUOUS_ACTION.label}
          </InlineLink>
        </p>
      )}
      {answer && suggested && model && (
        <>
          <ul className="held-model__offers">
            {[suggested, ...offered.filter((other) => other !== suggested)].map(
              (option) => (
                <li key={option.id}>
                  <label>
                    <input
                      type="radio"
                      name={group}
                      value={option.id}
                      checked={option.id === model}
                      onChange={() => setPicked(option.id)}
                    />
                    {/* As the sentence above names models: the version must fit. */}
                    <span>
                      {modelOptionLabel(option).replace(/^Claude (?=\S)/, '')}
                    </span>
                    {option === suggested && <small>Suggested</small>}
                  </label>
                </li>
              ),
            )}
          </ul>
          <div className="held-model__answer">
            <Button
              variant="primary"
              onClick={() => answer(model, waiting > 1)}
            >
              {waiting > 1 ? `Use for all ${waiting}` : 'Use for this message'}
            </Button>
            {waiting > 1 && (
              <Button onClick={() => answer(model, false)}>
                Only the first
              </Button>
            )}
          </div>
        </>
      )}
    </fieldset>
  );
}

/** Nobody answers where the first waiting message runs, so nothing was sent. */
export function SilentConnectionNotice({
  connection,
  own,
  waiting,
}: {
  connection: string;
  /** The reader queued it. */
  own: boolean;
  waiting: number;
}) {
  return (
    <div className="held-model" role="status">
      <p className="held-model__silent">
        <WarningGlyph />
        <span>
          {silentConnectionText(connection)}
          {own &&
            (waiting === 1
              ? ' Your message goes by itself when it answers again.'
              : ` These ${waiting} go by themselves when it answers again.`)}
        </span>
      </p>
    </div>
  );
}
