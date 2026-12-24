interface ListRead {
  data: unknown;
  error: unknown;
  isError: boolean;
  isSuccess: boolean;
  isLoading: boolean;
}

/** One instance: a failure is the same one until another comes. */
const NOT_A_LIST = new Error('The answer was not a list');

/**
 * A read whose answer must be a list. Any other answer is a failed read, so
 * the page says what did not load and asks again, and draws the rest.
 */
export function listRead<Query extends ListRead>(query: Query): Query {
  if (query.data == null || Array.isArray(query.data)) return query;
  return {
    ...query,
    data: undefined,
    error: NOT_A_LIST,
    isError: true,
    isSuccess: false,
    isLoading: false,
  };
}
