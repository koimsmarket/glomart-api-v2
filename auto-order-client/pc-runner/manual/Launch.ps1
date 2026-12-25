param([string]$Link)
$ErrorActionPreference='Stop'
if($args.Count -or $Link -cnotmatch '\Aglomart-dispatch://open/([1-9][0-9]{0,17})(?:/(CPKR|ALKR)/([0-9]{8}-[A-Z]?[0-9]{6,12}))?/?\z'){exit 1}
$id=$Matches[1]
$mall=$Matches[2]
$order=$Matches[3]
$profile=(Get-Item -LiteralPath 'HKCU:\Software\Glomart\DispatchProfiles').GetValue($id)
if(!$profile -or $profile -cnotmatch '\A(Default|Profile [1-9][0-9]{0,5})\z'){exit 2}
if(!(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA "Google\Chrome\User Data\$profile") -PathType Container)){exit 3}
$chrome=(Get-Item -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe').GetValue('')
if(!(Test-Path -LiteralPath $chrome -PathType Leaf)){exit 4}
$url="https://port-0-glomart-api-v2-mordwrnh222b6c36.sel3.cloudtype.app/dispatch/?profile=$id"
if($order){$url+="&mall=$mall&order=$order"}
# Intentional interactive window. Never accept an arbitrary URL or Chrome switch.
Start-Process -FilePath $chrome -ArgumentList @("--profile-directory=""$profile""",'--new-window',$url)
