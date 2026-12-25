[CmdletBinding()]
param([Parameter(Mandatory)][ValidatePattern('^[1-9][0-9]{0,17}$')][string]$Id,[switch]$Remove,[switch]$Check)
$ErrorActionPreference='Stop'
$folder=[Environment]::GetFolderPath('Startup')
if(!$folder){throw 'Startup folder unavailable'}
$file=Join-Path $folder "Glomart Dispatch $Id.lnk"
$profile=(Get-Item -LiteralPath 'HKCU:\Software\Glomart\DispatchProfiles').GetValue($Id)
if(!$profile -or $profile -cnotmatch '\A(Default|Profile [1-9][0-9]{0,5})\z'){throw 'Connect this profile first'}
if(!(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA "Google\Chrome\User Data\$profile") -PathType Container)){throw 'Missing Chrome profile'}
$chrome=(Get-Item -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe').GetValue('')
if(!(Test-Path -LiteralPath $chrome -PathType Leaf)){throw 'Missing Chrome'}
$url="https://port-0-glomart-api-v2-mordwrnh222b6c36.sel3.cloudtype.app/dispatch/?profile=$Id#recover"
$arguments="--profile-directory=`"$profile`" --new-window $url"
$shell=New-Object -ComObject WScript.Shell
$link=$shell.CreateShortcut($file)
if(Test-Path -LiteralPath $file){
 if($link.TargetPath -ne $chrome -or $link.Arguments -cne $arguments){throw 'Different startup shortcut exists'}
 if($Remove){Remove-Item -LiteralPath $file;return}
}elseif($Check -or $Remove){throw 'Not installed'}
else{
 $link.TargetPath=$chrome
 $link.Arguments=$arguments
 $link.Description="Glomart Dispatch $Id"
 $link.Save()
}
$verify=$shell.CreateShortcut($file)
if($verify.TargetPath -ne $chrome -or $verify.Arguments -cne $arguments){throw 'Shortcut verification failed'}
Write-Output "Startup verified: #$Id, $profile"
