# Copyright (c) 2026 Urbay Inc. All rights reserved.
#
# CI-180: runs one step of .github/workflows/anyagent-windows-build.yml and keeps its output readable without access to
# the job logs: everything the step prints is shown as usual and also saved to a file; when the step fails, the last
# -Tail lines go to the job summary ($GITHUB_STEP_SUMMARY) and are sent as ::error annotations (several annotations of
# -Chunk lines each, as one annotation holds only a few KB). Lines matching -NoticePattern (e.g. the smoke check's
# RESULT line) are sent as ::notice annotations whether the step passed or failed.
#
# What counts as a failure: only a terminating error (a `throw` in the block, or a cmdlet error: cmdlets run with
# -ErrorAction Stop) or a non-zero $LASTEXITCODE when the block ends. Text a native program writes to stderr (npm,
# gulp, node warnings) never fails a step by itself: native commands run with $ErrorActionPreference = 'Continue' and
# $PSNativeCommandUseErrorActionPreference = $false. The block must check $LASTEXITCODE after every native command
# whose failure matters (and throw), because only the last exit code is seen here.
#
#   & "$env:GITHUB_WORKSPACE/build/win32/anyagent-ci-step.ps1" -Name 'npm ci' -Command { npm ci; if ($LASTEXITCODE) { throw 'npm ci failed' } }

param(
	[Parameter(Mandatory = $true)][string]$Name,
	[Parameter(Mandatory = $true)][scriptblock]$Command,
	[int]$Tail = 80,
	[int]$Chunk = 20,
	[string]$NoticePattern = ''
)

# for this script's own code; the block runs with the settings below
$ErrorActionPreference = 'Stop'
$tempDir = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$safeName = ($Name -replace '[^A-Za-z0-9_-]+', '_')
$log = Join-Path $tempDir "anyagent-step-$safeName-$PID.log"

# workflow command text: % and line breaks must be encoded
function ConvertTo-AnnotationText([string]$text) {
	return $text.Replace('%', '%25').Replace("`r", '%0D').Replace("`n", '%0A')
}
# a property value (the title) also must not contain : or ,
function ConvertTo-AnnotationProperty([string]$text) {
	return (ConvertTo-AnnotationText $text).Replace(':', '%3A').Replace(',', '%2C')
}
function Remove-Ansi([string]$text) {
	return ($text -replace "`e\[[0-9;?]*[A-Za-z]", '')
}

$failed = $false
$failure = ''
$title = ConvertTo-AnnotationProperty $Name
$global:LASTEXITCODE = 0
try {
	$ErrorActionPreference = 'Continue'
	$PSNativeCommandUseErrorActionPreference = $false
	$PSDefaultParameterValues['*:ErrorAction'] = 'Stop'
	& $Command *>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath $log
	if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
		$failed = $true
		$failure = "exit code $LASTEXITCODE"
	}
} catch {
	$ErrorActionPreference = 'Stop'
	$failed = $true
	$failure = "$($_.Exception.Message)"
	"ERROR: $failure" | Tee-Object -FilePath $log -Append | Out-Host
} finally {
	$ErrorActionPreference = 'Stop'
	$PSDefaultParameterValues.Remove('*:ErrorAction')
}

$lines = @()
if (Test-Path $log) {
	$lines = @(Get-Content $log | ForEach-Object { Remove-Ansi $_ })
}

if ($NoticePattern) {
	foreach ($l in ($lines | Where-Object { $_ -match $NoticePattern })) {
		Write-Output "::notice title=${title}::$(ConvertTo-AnnotationText $l)"
	}
}

if (-not $failed) {
	exit 0
}

$last = @($lines | Select-Object -Last $Tail)
if ($env:GITHUB_STEP_SUMMARY) {
	$summary = @("### Failed: $Name", '', "Reason: $failure", '', "Last $($last.Count) lines of output:", '', '```text') + $last + @('```', '')
	$summary | Out-File -FilePath $env:GITHUB_STEP_SUMMARY -Append -Encoding utf8
}
$parts = [math]::Max(1, [math]::Ceiling($last.Count / $Chunk))
for ($i = 0; $i -lt $parts; $i++) {
	$part = @($last | Select-Object -Skip ($i * $Chunk) -First $Chunk) -join "`n"
	Write-Output "::error title=${title} failed ($($i + 1)/$parts)::$(ConvertTo-AnnotationText $part)"
}
if ($last.Count -eq 0) {
	Write-Output "::error title=${title} failed::$(ConvertTo-AnnotationText $failure)"
}
exit 1
