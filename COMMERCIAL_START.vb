
Try

    System.Threading.Thread.Sleep(250)

    Dim state As New System.Xml.XmlDocument()
    state.LoadXml(API.XML())

    Dim activeNode As System.Xml.XmlNode = state.SelectSingleNode("/vmix/active")

    If activeNode Is Nothing Then Exit Sub

    Dim activeNumber As String = activeNode.InnerText

    Dim activeInput As System.Xml.XmlNode = state.SelectSingleNode("/vmix/inputs/input[@number='" & activeNumber & "']")

    If activeInput Is Nothing Then Exit Sub

    Dim fileTitle As String = activeInput.Attributes("title").Value
    Dim fileName As String = System.IO.Path.GetFileNameWithoutExtension(fileTitle)

    If Not fileName.StartsWith("Master_VT_", StringComparison.OrdinalIgnoreCase) Then Exit Sub

    Dim parts() As String = fileName.Split("_"c)

    If parts.Length < 4 Then Exit Sub

    Dim clientName As String = parts(2).Trim().ToLowerInvariant()

    If clientName = "" Then Exit Sub

    Dim json As String = "{""client"":""" & clientName & """}"

    Dim http As New System.Net.WebClient()

    Try

        http.Encoding = System.Text.Encoding.UTF8
        http.Headers(System.Net.HttpRequestHeader.ContentType) = "application/json"

        ' SERVER (change if necessary)
        Dim response As String = http.UploadString("http://localhost:8088/api/commercial/auto", "POST", json)

        Console.WriteLine("COMMERCIAL AUTO: " & json)
        Console.WriteLine("SERVER RESPONSE: " & response)

    Catch ex As System.Net.WebException

        Console.WriteLine("HTTP ERROR: " & ex.Message)

        If ex.Response IsNot Nothing Then

            Dim serverResponse As System.Net.HttpWebResponse = CType(ex.Response, System.Net.HttpWebResponse)

            Console.WriteLine("HTTP STATUS: " & CInt(serverResponse.StatusCode).ToString())

            Dim reader As New System.IO.StreamReader(serverResponse.GetResponseStream())

            Console.WriteLine("SERVER ERROR: " & reader.ReadToEnd())

            reader.Close()
            serverResponse.Close()

        End If

    Finally

        http.Dispose()

    End Try

Catch ex As Exception

    Console.WriteLine("SCRIPT ERROR: " & ex.Message)

End Try
