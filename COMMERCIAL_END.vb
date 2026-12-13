
Dim client As New System.Net.WebClient()

Try
    ' Server (change here if necessary)
    Dim response As String = client.DownloadString("http://localhost:8088/api/commercial/end")

    Console.WriteLine("Commercial END: " & response)

Catch ex As Exception
    Console.WriteLine("Erro ao encerrar comercial: " & ex.Message)

Finally
    client.Dispose()
End Try
