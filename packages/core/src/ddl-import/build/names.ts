import type { NameSource } from '../../model/types.js';

/** The six white space characters of appendix A.1. */
const SPACE = /^[ \t\n\r\f\v]*$/;

/** The most characters of a comment taken for a name. */
const NAME_LIMIT = 60;

/** A comment of several lines, or longer than a name is, describes. */
const isDescription = (comment: string): boolean =>
  /[\n\r]/.test(comment.trim()) ||
  (comment.length > NAME_LIMIT && [...comment].length > NAME_LIMIT);

/**
 * The logical name of FR-04 (decision 15): the comment as written when it
 * has a character that is not white space and differs from the physical
 * name; else the physical name. A comment that describes is no name and is
 * kept apart (`docs/specs/physical-comment.md`).
 */
export function logicalName(
  comment: string | undefined,
  physical: string,
): { name: string; nameSource: NameSource; description?: string } {
  if (comment !== undefined && !SPACE.test(comment) && comment !== physical) {
    if (isDescription(comment)) {
      return { name: physical, nameSource: 'inferred', description: comment };
    }
    return { name: comment, nameSource: 'comment' };
  }
  return { name: physical, nameSource: 'inferred' };
}
