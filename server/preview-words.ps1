# On-device draft captions only. No sound output, recording file or network.
param([int]$OwnerPid, [switch]$SelfTest)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$language = [System.Globalization.CultureInfo]::GetCultureInfo('en-US')
$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($language)
try {
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    if ($SelfTest) {
        $wave = [System.IO.MemoryStream]::new()
        $speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()
        $speaker.SetOutputToWaveStream($wave)
        $speaker.Speak('Please take two seconds off the beginning of the video.')
        $speaker.Dispose()
        $wave.Position = 0
        $engine.SetInputToWaveStream($wave)
    } else {
        $owner = Get-Process -Id $OwnerPid
        $engine.SetInputToDefaultAudioDevice()
    }
    foreach ($name in 'SpeechHypothesized','SpeechRecognized','RecognizeCompleted') {
        Register-ObjectEvent -InputObject $engine -EventName $name -SourceIdentifier $name
    }
    $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
    while ($SelfTest -or !$owner.HasExited) {
        $msg = Wait-Event -Timeout 1
        if (!$msg) { continue }
        Remove-Event -EventIdentifier $msg.EventIdentifier
        if ($msg.SourceIdentifier -eq 'RecognizeCompleted') { break }
        $words = $msg.SourceEventArgs.Result.Text
        if ($words) { [Console]::WriteLine($words) }
    }
} finally {
    $engine.Dispose()
}
