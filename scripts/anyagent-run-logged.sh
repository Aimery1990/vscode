#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (c) 2026 Urbay Inc. All rights reserved.
#---------------------------------------------------------------------------------------------
#
# CI-182: runs a command in a GitHub Actions step and, when it fails, makes the failure readable without access to
# the job logs: the last lines of its output go into the job summary ($GITHUB_STEP_SUMMARY) and the error lines into
# an ::error annotation (annotations are visible on the public run page).
#
#   scripts/anyagent-run-logged.sh "<step name>" <command> [args...]
#
# CI-183: with ANYAGENT_NOTICE_PATTERN=<extended regex> set, every output line matching it (for example '^RESULT ' of a
# smoke check) also becomes a ::notice annotation, whether the command passed or failed. With ANYAGENT_ANNOTATE_TAIL=<n>
# the ::error annotation holds the last n output lines instead of the lines that look like errors.

set -uo pipefail
name="$1"
shift
log="${RUNNER_TEMP:-/tmp}/anyagent-step-$$.log"

"$@" 2>&1 | tee "$log"
rc=${PIPESTATUS[0]}
if [ -n "${ANYAGENT_NOTICE_PATTERN:-}" ]; then
	grep -E -- "$ANYAGENT_NOTICE_PATTERN" "$log" | tail -n 5 | while IFS= read -r line; do
		note=$(printf '%s' "$line" | cut -c1-1500 | sed -e 's/%/%25/g' -e 's/\r/%0D/g')
		echo "::notice title=${name}::${note}"
	done
fi
if [ "$rc" -ne 0 ]; then
	tail_lines=$(tail -n 120 "$log")
	# lines that look like errors; fall back to the last lines when none match
	err_lines=$(grep -E "error|Error|ERROR|ERR!|FAIL|[Ff]ailed|Cannot|not found|Killed|heap out of memory|Problem|nothing provides|conflict" "$log" | grep -v "^npm warn" | tail -n 25)
	# ANYAGENT_ANNOTATE_TAIL=<n>: the annotation is the last n lines instead (for steps that print their own summary last)
	if [ -n "${ANYAGENT_ANNOTATE_TAIL:-}" ]; then
		err_lines=$(tail -n "$ANYAGENT_ANNOTATE_TAIL" "$log")
	fi
	if [ -z "$err_lines" ]; then
		err_lines=$(tail -n 25 "$log")
	fi
	if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
		{
			echo "### ${name} failed (exit ${rc})"
			echo ""
			echo "Error lines:"
			echo '```'
			echo "$err_lines"
			echo '```'
			echo "Last 120 lines of output:"
			echo '```'
			echo "$tail_lines"
			echo '```'
		} >> "$GITHUB_STEP_SUMMARY"
	fi
	# workflow command escaping: % -> %25, CR -> %0D, LF -> %0A; keep the annotation short
	msg=$(printf '%s' "$err_lines" | cut -c1-400 | head -c 3500 | sed -e 's/%/%25/g' -e 's/\r/%0D/g' | awk 'BEGIN{ORS="%0A"} {print}')
	echo "::error title=${name} failed (exit ${rc})::${msg}"
fi
rm -f "$log"
exit "$rc"
