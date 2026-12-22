' AIIMUT OFFICE — hidden launcher (idempotent)
' 1) Kalau kantor sudah hidup di port 4747, keluar tanpa melakukan apa-apa.
' 2) Kalau belum, jalankan supervisor.js lewat node.exe secara tersembunyi.
'    Supervisor men-spawn server.js dan auto-restart kalau crash.

strNode       = "C:\Program Files\nodejs\node.exe"
strSupervisor = "C:\Users\Imam Muttaqien\Documents\Default Project\ai-office\supervisor.js"
strLog        = "C:\Users\Imam Muttaqien\Documents\Default Project\ai-office\logs\office.log"

' --- cek health dulu (tanpa menampilkan apa pun) ---
On Error Resume Next
Set http = CreateObject("MSXML2.XMLHTTP")
http.Open "GET", "http://127.0.0.1:4747/api/health", False
http.Send
If Err.Number = 0 Then
  If http.Status = 200 Then
    WScript.Quit 0
  End If
End If
Err.Clear
On Error GoTo 0

' --- belum hidup → jalankan supervisor (hidden) ---
On Error Resume Next
Set ws = CreateObject("WScript.Shell")
ws.Run """" & strNode & """ """ & strSupervisor & """", 0, False
On Error GoTo 0

' --- catat ke log ---
On Error Resume Next
Set fso = CreateObject("Scripting.FileSystemObject")
Set ln = fso.OpenTextFile(strLog, 8, True)
ln.WriteLine "[" & Now & "] AIIMUT OFFICE launched via VBS hidden launcher"
ln.Close
On Error GoTo 0

WScript.Quit
