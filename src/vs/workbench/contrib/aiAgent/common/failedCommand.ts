/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * AI-07: where the command of a test failed. A test that compares (`[ "$(wc -l < out.txt)" = 3 ]`, `grep -q total`) fails
 * without a word. Then nobody can see whether the work or the test is wrong. (Seen with the real model: the "wc" of macOS
 * prints spaces before the number, the result was right, and three attempts were spent on it.)
 *
 * So bash itself says at the end, on stderr, which command of the line failed, and a comparison also with its values:
 *
 *     It failed at: [ "$(wc -l < "$D/out.txt")" = 3 ]
 *       with its values: [ '       3' = 3 ]
 */

/** Characters of the command and of its values. A longer command is a program of its own, and that says itself what failed. */
const SHOWN_MAX = 300;

/** Programs that only read and are done at once: a comparison with them may be looked at a second time. */
const QUICK = /^(?:wc|cat|grep|egrep|fgrep|cut|tr|head|tail|sed|awk|sort|uniq|echo|printf|jq|ls|basename|dirname|stat|date|rev|nl|paste|cmp|diff|test|\[)$/;

/** What the traps would change: the state they keep themselves, and traps and traces of the script. In `( ... )` they see nothing. */
const LEFT_ALONE = /\bPIPESTATUS\b|\bBASH_COMMAND\b|\$_\b|\$\{_\}|\btrap\b|\bset\s+-\w*x|\bpipefail\b|\bexec\b|(?:^|[;&|{!\n])\s*\(/;

/** The script with a line in front that lets bash tell this. The exit code and the output of the script stay as they are. */
export function tellingWhereItFails(script: string): string {
	const bare = script.replace(/'[^']*'|"(?:\\.|[^"\\])*"/gs, '""').replace(/^\s*cd\s+(?:""|[^\s;&|]+)\s*&&/, '');
	if (!/[;&|\n]|^\s*(?:\[|test\s)/.test(bare) || LEFT_ALONE.test(bare) || LEFT_ALONE.test(script.replace(/'[^']*'/gs, ''))) {
		return script; // (without a separator it is one program: that says itself what failed)
	}
	const slow = [...new Set([...script.matchAll(/(?:\$\(|`|\|)\s*([^\s;&|<>()`"']+)/g)].map(m => m[1]).filter(name => !QUICK.test(name)))];
	return `${SAYS_IT(slow.every(name => /^[\w./-]+$/.test(name)) ? slow : ['$(', '`'])}${NOTES_THE_FAILED_ONE}\n${script}`;
}

/** The command of the line it named as the one that failed; undefined: it named none. */
export const failedAt = (output: string): string | undefined => [...output.matchAll(/^It failed at: (.+)$/gm)].at(-1)?.[1];

/*
 * Bash runs this before every command: "$?" is then what the command before gave. What only prints, sets a variable or
 * ends the script does not hide the one that failed (`... || { echo "$out"; exit 1; }`); every other one that works does.
 */
const NOTES_THE_FAILED_ONE = `__f=;__p=;trap 'if [ $? -ne 0 ];then case $__p in exit*|return*);;*)__f=$__p;;esac;else case $__p in echo*|printf*|cat*|[A-Za-z_]*=*);;*)__f=;;esac;fi;__p=$BASH_COMMAND' DEBUG`;

/*
 * At the end (both values are taken in one command: the traps note the next one as well). The values of `[ ... ]` are the
 * words it got; `[[ ... ]]` has a syntax of its own, so there it is what `set -x` prints (without its backslashes; LC_ALL: else it breaks other letters).
 * A comparison that calls a `slow` program, or asks how the command before ended, is only named, not done again.
 */
const SAYS_IT = (slow: readonly string[]) => 'trap \'__c=$? __g=$__f;trap - DEBUG;'
	+ `if [ $__c -ne 0 ]&&[ -n "$__g" ]&&[ \${#__g} -le ${SHOWN_MAX} ];then echo "It failed at: $__g">&2;__v=;case $__g in `
	// ("$?" would be how the last command of this trap ended)
	+ `${['$?', ...slow].map(s => `*"${s.replace(/[$`]/, '\\$&')}"*`).join('|')});;`
	+ '"[ "*|"test "*)eval "set -- $__g";for __a in "$@";do case $__a in ""|*[[:space:]]*)__a="\\"$__a\\"";;esac;__v="$__v $__a";done;;'
	+ '"[[ "*)__v=" $( (LC_ALL=C;PS4=;set -x;eval "$__g") 2>&1|tail -n 1)";__v=${__v//\\\\/};;esac;'
	+ `if [ -n "$__v" ]&&[ "$__v" != " $__g" ];then echo "  with its values:\${__v:0:${SHOWN_MAX}}">&2;fi;fi;exit $__c' EXIT;`;
