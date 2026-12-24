# Run from a permanent, local folder under the current Windows user.
[CmdletBinding()]
param(
 [ValidatePattern('^[1-9][0-9]{0,17}$')][string]$Id,
 [ValidatePattern('^(Default|Profile [1-9][0-9]{0,5})$')][string]$Directory,
 [switch]$Remove
)
$ErrorActionPreference='Stop'
$registry='HKCU:\Software\Classes\glomart-dispatch'
$map='HKCU:\Software\Glomart\DispatchProfiles'
$launcher=Join-Path $PSScriptRoot 'Launch.ps1'
$engine=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if(!(Test-Path -LiteralPath $engine -PathType Leaf)){throw 'Windows PowerShell not found.'}
$command='"'+$engine+'" -NoProfile -NonInteractive -WindowStyle Hidden -File "'+$launcher+'" "%1"'
if(Test-Path -LiteralPath $registry){
 if((Get-Item -LiteralPath "$registry\shell\open\command").GetValue('') -cne $command){throw 'Protocol already registered by another installation.'}
}
if($Remove){
 if(!$Id){throw 'Specify -Id to unlink.'}
 Remove-ItemProperty -LiteralPath $map -Name $Id
 if((Get-Item -LiteralPath $map).ValueCount -eq 0){
  foreach($path in @("$registry\shell\open\command","$registry\shell\open","$registry\shell",$registry)){
   if((Get-Item -LiteralPath $path).SubKeyCount -eq 0){Remove-Item -LiteralPath $path}
  }
 }
 return
}
if(!$Id -or !$Directory){throw 'Use -Id 1 -Directory "Profile 2"'}
if(!(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA "Google\Chrome\User Data\$Directory") -PathType Container)){throw 'Chrome profile not found.'}
if(!(Test-Path -LiteralPath $map)){New-Item -Path $map -Force | Out-Null}
$key=Get-Item -LiteralPath $map
foreach($n in $key.GetValueNames()){
 if(($n -eq $Id -and $key.GetValue($n) -ne $Directory) -or ($n -ne $Id -and $key.GetValue($n) -eq $Directory)){throw 'Existing connection. Unlink it first.'}
}
New-Item -Path "$registry\shell\open\command" -Force | Out-Null
Set-Item -LiteralPath $registry -Value 'URL:Glomart Dispatch'
New-ItemProperty -LiteralPath $registry -Name 'URL Protocol' -Value '' -Force | Out-Null
Set-Item -LiteralPath "$registry\shell\open\command" -Value $command
New-ItemProperty -LiteralPath $map -Name $Id -Value $Directory -Force | Out-Null
Write-Output "Connected #$Id to $Directory"
