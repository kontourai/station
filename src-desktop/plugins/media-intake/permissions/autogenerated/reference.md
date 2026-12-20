## Default Permission

Read images from the system clipboard when the person asks to paste one, take images shared into Station from another app (`take_shared_images`), listen for the `sharedImages` nudge, and tell the native text-selection menu whether the current selection can be cited and what its **Cite** item says (`set_cite_available`). Returns image bytes only; never writes the clipboard or opens a URI the person did not share, and adds no menu item other than Station's **Cite**, whose label is one short line of text from the page.

#### This default permission set includes the following:

- `allow-read-clipboard-images`
- `allow-take-shared-images`
- `allow-set-cite-available`
- `allow-register-listener`
- `allow-remove-listener`

## Permission Table

<table>
<tr>
<th>Identifier</th>
<th>Description</th>
</tr>


<tr>
<td>

`station-media-intake:allow-read-clipboard-images`

</td>
<td>

Enables the read_clipboard_images command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`station-media-intake:deny-read-clipboard-images`

</td>
<td>

Denies the read_clipboard_images command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`station-media-intake:allow-register-listener`

</td>
<td>

Enables the register_listener command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`station-media-intake:deny-register-listener`

</td>
<td>

Denies the register_listener command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`station-media-intake:allow-remove-listener`

</td>
<td>

Enables the remove_listener command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`station-media-intake:deny-remove-listener`

</td>
<td>

Denies the remove_listener command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`station-media-intake:allow-set-cite-available`

</td>
<td>

Enables the set_cite_available command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`station-media-intake:deny-set-cite-available`

</td>
<td>

Denies the set_cite_available command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`station-media-intake:allow-take-shared-images`

</td>
<td>

Enables the take_shared_images command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`station-media-intake:deny-take-shared-images`

</td>
<td>

Denies the take_shared_images command without any pre-configured scope.

</td>
</tr>
</table>
