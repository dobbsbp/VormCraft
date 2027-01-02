# Changelog

What changed in each version of VormCraft. The section for a version is also shown in the app's
update prompt, so it is written for people using the app: plain sentences and "- " bullets, no
bold or other formatting (versions up to 0.2.0 show the notes as plain text).

## 1.0.4

Sun and shadows, a Components panel, and a safer desktop app.

- New: shadows. Switch them on in the Style menu, then choose Sun and shadows to set the time, the date, the place and which way north is. The sun stands where it really would, and glass lets the light through.
- Shadows are saved with the design, and each scene remembers its own, so you can show a morning and an evening view.
- New: the Components panel lists every component in your design, with a picture and the number of copies. Click one to select all its copies, double-click to edit it, or place another copy, rename it or delete it.
- Placing a Library object you have changed in this design now gives you the original again, beside the changed ones.
- Replace: put a component in place of whatever is selected. Each one keeps where it stands, how it is turned and its size.
- A copy of a component can now have a name of its own, and a component can have a description. Both are in Entity Info.
- The Windows and Linux apps are safer: VormCraft can now open and save only the files you choose, instead of any file on the computer.
- Google Drive in the Windows and Linux apps: your lasting sign-in now stays in a protected part of the app. You stay signed in.

## 1.0.3

VormCraft now speaks 14 languages.

- New languages: Indonesian, Spanish, Italian, French, German, Russian, Filipino, Japanese, Chinese (Simplified), Korean, Thai, Malay and Vietnamese, besides English. Menus, tools and their hints, messages, Settings and the Library are all translated.
- Choose the language with the new globe button at the top, next to Settings. VormCraft changes to it at once, and the design you have open stays open, saved or not. The first time, it starts in the language of your computer or browser if it has it.
- The new languages are marked Beta until someone who speaks them has checked them. You can help: Help, then Improve This Translation.
- Search finds tools, commands and Library items by their English names too. Keyboard shortcuts are the same in every language.
- Release notes, the website and the instructions copied for an AI are still in English.

## 1.0.2

- Snapping: drawing along the red, green or blue axis now stops exactly where the axis meets an edge or a guide, without pressing an arrow key. The label names both, such as "On Edge, Red Axis". Corners and midpoints nearby still come first.

## 1.0.1

Shapes are now drawn through each other, and drawing and importing are faster.

- Rectangles, circles and polygons are now drawn through other shapes in the same plane: where they cross, both are split, so two overlapping rectangles make three faces. Before, a shape started on another one was cut off at its edge, and one started beside it lay over it without crossing it. Hold Shift as you click to keep the old behaviour. A shape running off the top of a solid still stays on the top.
- Drawing on large faces, importing big meshes and building Library items are faster: drawing many shapes onto one face is about 7 times faster, and importing a 45,000-triangle mesh about 5 times faster.

## 1.0.0

VormCraft 1.0. New in this version: Subtract and Intersect, Make Separate Solid, hiding and showing a few things at a time, and a desktop window that opens as you left it.

- New Shapes button on the toolbar, with Merge Shapes, Subtract and Intersect. They are also in the right-click menu under Shapes, and in Search.
- Subtract: select the shapes, choose Subtract and click the one to keep. The others are removed and leave their form cut out of it, so a cylinder pushed through a box leaves a round hole. With nothing selected, click the shape to keep, then the shape to cut away.
- Intersect: select two or more solids to keep only the space they all fill.
- Subtract is also in the tools on the left, with the key X. Press Ctrl first to keep the shapes you cut away.
- Both work on loose solids and on groups. A group that is cut stays a group, with its name, tag and paint. Cutting one copy of a component makes it a component of its own and leaves the other copies as they were. If the shapes do not overlap, VormCraft says so and changes nothing.
- Merge Shapes has moved into the right-click menu's new Shapes submenu.
- Merge Shapes, Subtract and Intersect now turn a solid that is inside out the right way first, instead of treating it as a hole.
- When two shapes are really one solid (a box drawn on another shape's face and pulled out), Subtract and Intersect explain how to make them separate.
- Cuts and joins are now worked out in full precision, so thin walls stay exact even on a model far from the origin, and cutting there is faster.
- On a narrower window the top bar stays on one row for longer: Import, Library, Shapes and Export show only their icons first.
- The red, green and blue axes, and guide lines, now run out to the horizon, instead of stopping just past the model.
- Select All (Ctrl+A) and the Lasso now select text labels too.
- Hide (Ctrl+H) now hides everything selected: faces and text labels as well as lines and groups, so Ctrl+A then Ctrl+H hides the whole design. Hidden faces are still saved and exported.
- The desktop app now opens as you left it: maximised, or at the size and place it had, even after a crash. A window left on a screen that is no longer connected opens on the main screen. Settings → Reset window size and position puts it back to the default.
- New Make Separate Solid (right-click → Shapes, the Shapes button, Search): click a box pulled out of another shape's face, and it becomes a closed solid in a group of its own, ready for Subtract, Intersect or Merge Shapes. The shape it came from is closed and whole again.
- A shape being drawn far beyond the rest of the model (a large rectangle, say) is no longer cut off in the distance while you draw it.
- Solids that are inside out (faces facing in, from older versions or other programs) are now turned the right way round when a file is opened or imported, and by Push/Pull. Opening says how many were turned, and Ctrl+Z puts them back.
- Entity Info now reports a face that cannot be filled (one that would be drawn with a gap, as a twisted outline from a damaged file would be).
- Hidden things can now come back a few at a time instead of all at once:
  - Click what the status bar says is hidden for a list of your hides, newest first, and bring back just one. Ctrl+Alt+H brings back the last one.
  - Show now draws hidden faces faded and hidden labels greyed, as well as hidden lines dashed. Click, box or lasso a few, then press Ctrl+H (or right-click → Unhide) to bring back only those.
  - New Hide Others (right-click, Search) hides everything except the selection, to work on one part. Show Others brings back just what it hid.
  - Unhide All inside an open group brings back only what is hidden in that group.
- Snapping no longer catches the corners of lines that are hidden.
- 3D Text marks the fonts that are not on this computer, instead of quietly using another one.
- After Hide (Ctrl+H), Undo or the Eraser, the line or face that was under the cursor no longer stays highlighted until the mouse moves.
- Merge Shapes on a component keeps it a component of its own, with its tag, as Subtract and Intersect do.
- Follow Me round the outline of a face (a picture frame, a dish standing on a plate) now cuts that face back to the part outside the new solid, so the two no longer overlap. The face keeps the picture inside the frame, or the plate's rim.
- With a section cut on, snapping no longer catches points on the side that is cut away.
- A cut or join that fails part-way now leaves the model exactly as it was.
- STL files with impossible numbers in them are refused with a message, and DXF curves with damaged numbers are skipped and counted.
- STL export: if making curves finer would leave a gap in a solid, that solid is exported at its drawn detail instead, and the message says so.
- Drawing for a long time no longer slowly uses up graphics memory.
- A DXF drawing whose blocks expand to more than a million lines is refused with a message, and a SketchUp file that places components inside one another millions of times no longer freezes the window while it is counted.
- Undo steps and History versions that would unpack to more than 500 MB (a damaged file) are refused instead of taking the app down, and an undo step or version that cannot be read is explained in the status bar.
- Library preview pictures of earlier versions, or of items no longer in the Library, are now removed.
- Long Google Drive file lists load reliably, and loading settings from Drive says which ones could not be stored when the browser's storage is full.

## 0.9.8

- Sign in to Google Drive with your phone: on a TV, or wherever typing is hard, scan the code on the screen with your phone and allow access there. In the web version, Connect Google Drive asks which way you want.
- Signed in with your phone, you can choose to stay signed in on that device.
- Designs are now saved as compressed .vorm files, 3 to 5 times smaller than before. They open in VormCraft 0.9.4 and later.
- To send a design to someone using VormCraft 0.9.3 or older, use Save a Copy for Older VormCraft (press Shift+S to search for it).

## 0.9.7

- After saving, VormCraft says where the design was saved, with a button to show it in its folder (or open its folder in Google Drive).
- The design's name next to the logo shows whether it is saved on this computer or in Google Drive; point at it to see the folder. Design Properties shows it too.
- The new arrow beside Save opens a menu: Save As on this computer, Save to Google Drive, Save a Copy Without History, and Show in Folder.
- With Google Drive connected, the first save of a new design asks whether it goes on this computer or in Google Drive.
- Save As (Ctrl+Shift+S) on a design in Google Drive now saves a new file in Google Drive.
- The Save window starts in the folder you last saved in, or in Documents.

## 0.9.6

- Tags (called layers in other programs): give groups a tag, then hide or show everything with that tag at once in the new Tags panel. Entity Info shows a group's tag and can change it.
- Scenes remember which tags are hidden.
- SketchUp files bring their tags with them. Everything on every tag comes in, and the import window lets you choose which tags start hidden; tags hidden in SketchUp start hidden.
- The SketchUp import now says when a file refers to groups or components that are missing from it, instead of leaving them out without a word.
- Each layer of a DXF drawing comes in tagged with the layer's name.

## 0.9.5

- Drawing or moving locked to an axis with the arrow keys now stops on an edge or guide the line crosses, as it does without the lock.
- It catches the edge without careful aiming: only how far along the line the mouse is matters, not how far beside it.

## 0.9.4

- VormCraft can now open the smaller, compressed .vorm files that the next version will save. This version still saves files as before, so they keep opening in every 0.9 version.
- Files saved by a later version of VormCraft can be opened when they allow it; anything this version does not know about is left out, and VormCraft says so. A file it cannot read at all offers the update.
- Importing a very large SketchUp file no longer crashes VormCraft. When a small part is placed thousands of times (tiles, say), the import window offers to leave it out, and a model still too large to hold is refused with a message.

## 0.9.3

- Moving, rotating or changing one object in a large design no longer pauses: only what changed is drawn again.

## 0.9.2

- The web addresses and the e-mail address in About VormCraft can be clicked.
- Zooming with the mouse wheel, orbiting and panning are smooth: the view glides instead of jumping.
- Moving the mouse over large designs, such as a furnished room, is much faster.
- Snapping and the tools' previews keep up with the mouse in large designs, even when moving or rotating a whole room.

## 0.9.1

- Large designs, such as big imported models, can be opened after saving. Before, they could be reported as damaged. Zoom Selection and Flip work on large selections too.
- An autosaved copy recovered after a crash keeps its undo steps.
- Cancelling New or Open after choosing Discard changes, or a file that fails to open, no longer deletes the autosaved copy of your work.
- Saving in the desktop app writes the new file beside the old one first, so running out of disk space or a crash while saving cannot damage the saved design.
- Customise…: a mistake in a setting that is then hidden no longer keeps Place switched off.
- Pressing keys in a list (such as the Library's Room) no longer switches tools or deletes what is selected.
- Show in Google Drive in the Drive window opens your browser from the desktop app.
- Switching Google Drive off in Settings stops any autosaved copy waiting to upload, and Save writes to this device again.
- DXF files with very large arc angles no longer make the import hang.
- The SketchUp import warning no longer says VormCraft has no components, and the Linux app names itself Linux app when saving settings to Google Drive.
- Designs and settings files are checked more strictly, so a damaged or tampered file cannot add anything unexpected to the app.
- The web app now only runs its own code and only connects to Google for Drive, as the desktop app already did.
- Moving the mouse over a design with a large selection is lighter: the selection is no longer drawn again on every move.

## 0.9.0

- Design with AI: describe what you want, copy the instructions VormCraft writes for you into any AI chat you use, and paste its answer back with Import AI design. VormCraft checks the design, shows a picture and its size, and places it like a Library item. Nothing is sent anywhere by VormCraft.
- If the AI's design has a mistake, VormCraft lists each problem and where it is, with a button to copy them back to the AI to fix.
- Designs from an AI can have settings, such as width or the size of a hole, that you change with Customise… before placing.
- Customise Library items to your own sizes: click Customise… under an item, type the sizes, and place it. A picture and the overall size follow what you type, and anything that cannot be made says what to change.
- Most Library items can be customised: tables, chairs, sofas, beds, wardrobes, chests of drawers and other furniture (with the number of drawers, doors, shelves or seats), kitchen units, the fridge, bath, shower, mirrors, TVs and monitors by screen size, the floor lamp, rugs (round too), picture frames and the clock. A table 1.2 m wide, 60 cm deep and 70 cm tall, for example, or a dresser with two columns of drawers.
- Doors and windows can be any width and height, and windows any height above the floor. The opening they cut in the wall follows.
- New in the Library: a keyboard (full size or compact), a mouse, a tablet and a smartphone, for the office desk.
- Screens on the laptop, TVs and monitors, and some appliance doors no longer show doubled edges or flicker when seen from further away.
- New in the Library: a phone stand made to fit your phone. Type its thickness and height and the angle you want, and the stand gets a slot that fits, a lip in front, room for the charging plug and a base deep enough not to tip over.
- New in the Library: a light fixture as a box, tapered box, cylinder, cone or dome, at any size, with a cord of any length and a choice of colours.

## 0.8.0

- Import DXF drawings from CAD programs (AutoCAD, Rhino, Fusion, LibreCAD and others). Choose how finely curves are divided: circles and arcs become true circles with the number of segments you pick, and other curves follow the drawing as closely as you ask. A live count shows how many edges that makes.
- Arcs and circles that CAD programs save as splines (Rhino's Make2D does this) are found and come in as true circles.
- Each layer comes in as its own group, and you choose which layers to bring in. Hidden-line layers start unticked.
- Closed outlines become faces you can push and pull, with holes where shapes sit inside others, and 3D wireframes that close up become solids.
- Blocks are placed as drawn, texts come in as labels and dimensions as dimensions.

## 0.7.0

- Folders in Google Drive: keep your designs in folders inside the VormCraft folder, and folders inside those. Open and Save show the folders, with the path at the top to go back up, and a New folder button.
- Rename, move and delete designs and folders in Google Drive: use the ⋯ button next to each one, or right-click it. Deleting moves them to the Google Drive bin, and a folder with designs in it asks twice.
- Save to Google Drive starts in the folder the open design is in. If the name is already used there, choose Replace or Keep both.
- All designs, in Open from Google Drive: every design VormCraft saved, newest first, with its folder and a search box. It also finds designs that were moved to another place on the Google Drive website.

## 0.6.0

- VormCraft for Linux: AppImages for ordinary PCs (x86_64) and for ARM computers such as a Raspberry Pi 5 (ARM64), on the Releases page. They update themselves like the Windows app, as long as the AppImage is in a folder you can change, such as your home folder.
- On Linux, About and Settings show the graphics chip VormCraft draws with, and any other chip in the computer, and VormCraft warns when it is drawing without a graphics card.
- On Linux, the Google Drive sign-in is kept in the system keyring (GNOME Keyring or KWallet). Without one, VormCraft keeps it until it closes.

## 0.5.16

- Components: right-click a group (or some geometry) and choose Make Component. Copies of it stay linked, so changing one changes them all, even copies that are turned, resized or mirrored. Make Unique (right-click) unlinks a copy. Entity Info shows how many linked copies there are.
- Library objects come in as components: placing the same object again adds another copy of it, and the file stores its shape only once, so designs with many chairs or windows stay small.
- Section Plane tool: click a face to cut the model there and see inside, or click the ground for a level cut, then type a distance to move the cut (for example 1200 for a floor plan). Move a plane later by dragging its outline with the Section Plane tool, and the cut follows as you drag (it snaps to points on the model, or type how far), or with Move and Rotate. Section tips in the status bar explain it all. The cut is outlined and filled in dark grey. To remove a section plane, click its outline and press Delete, or click it with the Eraser. Right-click it for Reverse Cut, Turn Cut Off and Hide Section Planes. Scenes remember which cut is on.
- Wall tool: click along the floor to draw walls, typing each length if you like, and click the first corner again to close a room. Type the thickness and height, such as 150, 2700, and press Ctrl to put the walls centred on the line, to its left or to its right. The walls are one closed solid in a group of their own.
- Doors and windows in the Library (Doors and windows): point at a wall and click, and the door or window turns to face out of the wall, sits in the middle of it and cuts its own opening. Doors stand on the floor; windows go in at their usual height.
- Files saved by this version need this version or newer to open.

## 0.5.15

- Windows and doors through walls: a rectangle drawn on a wall and pushed in as far as the wall is thick, or further, now cuts a hole right through. Before, walls made by pulling up an offset rectangle (open underneath) got a box poking through them instead.

## 0.5.14

- Move a shape by its centre: with the Move tool, bring the cursor near the middle of a face and a small orange × marks its exact centre. This works on faces at any angle, and for where it goes, so shapes line up centre to centre.
- Rotate and Scale snap to face centres too, so you can turn or resize a shape about its middle. The Circle and Polygon tools can put their centre there.
- Spheres the easy way: draw a flat circle, then an upright circle (press → while drawing) with its centre on the flat circle's centre. Select the flat circle, choose Follow Me and click the upright circle. Before, this was refused.
- An upright rectangle across the middle of a circle turns into a cylinder in the same way.
- Springs and coils with Follow Me: make a ring as usual (select a flat circle, click a small upright circle on its edge), then type the turns and the rise per turn, for example 5, 40mm, and press Enter. Add a third number to make each turn wider (5, 40mm, 10mm), or use no rise for a flat coil (3, 0, 25mm). Type again to change it. Any profile works, such as a square for a square spring.
- The Circle and Polygon tools say in the status bar when they are locked upright, and the lock comes off once you use another tool, so the next circle is not drawn standing up by surprise.
- While Follow Me is in use, a Spiral tips button at the bottom of the window explains how to make a spring or coil, step by step.
- Scale shows a yellow box round what you select (or point at), with grips on its corners, edges and sides. Drag a corner to resize in proportion, or the middle of a side to stretch it one way. Hold Shift to stretch each way on its own, or Ctrl to scale about the centre. You can still type a factor or a new size while dragging.
- Snapping to lines already in the model is easier: they are caught from a little further away, and a line nearer the cursor now wins over the red, green or blue axis line.

## 0.5.13

- Circles and polygons can stand upright: press → or ← while drawing (↑ lays them flat again), as with rectangles and arcs. This is how you draw a profile for Follow Me.
- Point at a line, then press ↓: a circle or polygon stands square across that line, whatever angle it runs at, and Rotate turns things about that line.
- Rotate now looks like a protractor: tick marks every 15 degrees and the angle you have turned written beside it.
- Typing the number of sides works for every arc now, as it does for circles: after the first click, type it and press Enter (or press Enter to keep the number shown). Before, a 2-point arc or a centred arc took the number as a length. Polygons ask for their sides the same way. Type a length with a unit (like 10cm) to give the radius straight away.
- Triple-click a line to select everything joined to it: all the lines drawn one after another and any shape they touch. Triple-clicking a face does the same.
- Follow Me along lines drawn one after another: select just one of them and it follows them all (hold Shift when clicking the profile to follow only that one). Paths can go up slopes, too.
- Follow Me makes rings, spheres, domes, bowls, pipes and elbows, picture frames, rounded edges and grooves cleanly: one smooth, closed solid each time.
- Follow Me explains mistakes instead of making a strange shape: picking the path and profile the wrong way round (which made a squashed football), or a profile lying flat along the path.
- A round pipe bending from a straight part into a curve is smooth all along, without a line at the bend.
- A profile drawn into a solid and swept round it cuts a groove; one drawn against it joins on.
- The circle you sweep a sphere, dome or cylinder round no longer stays behind inside or under it.

## 0.5.12

- Sky and ground: the view now shows a sky above the horizon and ground below it. Choose a clear sky or soft clouds, and plain, grass, paving or sand ground, with your own colours, or go back to a plain colour (Style menu, Sky and ground). Your choice is kept on this device, and a scene can keep its own.
- Save your settings to Google Drive (Drive menu): each device is saved under its own name, so your laptop and tablet can keep different settings. Load them back later, or load one device's settings onto another to set it up the same way.
- Entity Info shows the volume of solids and groups. Select up to five and each is listed with the total; select more and you get how many and the total.
- Entity Info says whether a shape is a proper solid. If it is not closed, inside out, or pressed against another solid, it says so in red and how to fix it, and Select open edges shows where it is open.
- A shape drawn against a solid and pushed out beside it now joins the solid, instead of leaving two solids pressed together with faces inside.
- Reverse Faces no longer turns a whole solid inside out by mistake. A solid that is already inside out can still be turned the right way.
- Follow Me no longer makes inside-out solids when the profile faces the other way.
- Typing 0 as a Move distance is refused, so a copy can no longer land exactly on top of the original.

## 0.5.11

- Hide lines: select lines, or faces to hide the lines between them, and press Ctrl+H (or right-click and choose Hide). The faces stay as they are; only the black line goes. Groups can be hidden the same way.
- Unhide all (Ctrl+Shift+H, or right-click) brings back everything hidden. While anything is hidden, the status bar says how much, with buttons to show the hidden lines or bring everything back.
- Show hidden lines draws them dashed, so you can click a few and right-click → Unhide to bring back only those.
- The Views button now goes to the next standard view each time you click it (Iso, Top, Front, Right, Back, Left). Right-click it to pick one from the list.
- Units for each design: millimetres, centimetres, metres, inches, feet, or feet and inches (like 3' 6 1/2"). New asks which to use. Click the design's name (or the units button by the Measurements box) to change them; nothing changes size. A number typed without a unit means the design's unit.
- Dimension tool: click a line, or two points, and pull out to show its length from end to end, with dashed lines and arrows. Drag the value to move it further out, and double-click it to type your own text.
- Labels can be dragged to a new place, and double-clicked to change their text.
- Choose your tools: right-click a tool to remove it from the palette, or use Customise Tools (with an Essentials set). Tools you leave out still work from their keys and Search, and wait under the ... button at the end of the palette. New tools in later versions wait there too if you have trimmed your palette.
- Designs saved with this version use file format 7 and need this version or later to open.

## 0.5.10

- 3D Text (in the tools): type some words, pick a font, letter height and how far to push them out, and place them as solid letters, standing up or lying flat. They can be painted, pushed, cut and 3D printed like any shape.
- Text labels are easy to erase now: press Delete after placing or clicking one with the Text tool, click it with the Eraser, drag a box round it, or right-click it and choose Erase.
- The Materials window floats over the view (drag it by its title) and can stay open with the other panels. Colours and textures have tabs of their own, sorted into groups, with more of each: Cream, Grey, Maroon, Terracotta, Olive, Mint, Sky Blue, frosted and tinted glass, Dark Wood, Marble, Paving, Gravel, Brushed Metal and Fabric.
- The outline of a Library item while you place it is now thin and black instead of blue.
- Arrange the tools your way: drag a tool in the palette to a new place, and right-click the palette to move it to the right side of the view or put the tools back in order. Your layout is remembered.
- The top bar can be hidden for more room (the arrows at its right end); the small tab left at the top brings it back.
- The design's name now shows next to the logo (with • while it has unsaved changes), and Viewer mode is the blue eye button beside it.

## 0.5.9

- Library (toolbar): 49 household objects at real sizes to place in your model: furniture, kitchen units and appliances, bathroom fittings, electronics, lighting and decor. Search by name or other words (couch, fridge, telly; typos are fine), narrow by room or kind, pick a size (a bed in Single to King, a TV from 43" to 75"), click it, then click in the model. Arrow keys turn it before you place it. Each object comes in as a group, with a group for each paint so parts are easy to recolour.
- The toolbar fits on one row again: the six standard views and the four face styles are now one button each, with a menu.
- Fixed: in some layouts (holes lined up in a row, such as four legs under a table top) a face could be left with a gap in its triangles, so later push/pulls or merges on it failed.

## 0.5.8

- Merge Shapes: solids now merge even when flat faces are selected with them (such as the circle left inside a Follow Me ring), and when it cannot merge, it says why instead of being greyed out.
- The toolbar's STL and OBJ buttons are now one Export button (STL for 3D printing, or OBJ), with an outward arrow so it no longer looks like Import.

## 0.5.7

- Google Drive saving now works with any Google account: Google has verified VormCraft. The "in testing" warning is gone.

## 0.5.6

- Viewer mode for phones, foldables and tablets: tap the eye (Viewer) next to the logo. The tools are put away. One finger pans; two fingers pinch to zoom and move to orbit, at the same time; a flick keeps the view gliding; double-tap centres on a point. Exit viewer, Zoom to fit, Open, Google Drive and a resolution setting (the gear, if moving the model is slow) are in the corner.
- Merge Shapes in the right-click menu: select two or more shapes (Shift-click) and right-click. Overlapping flat faces in one plane merge into one face. For solids and groups you choose Unify (one solid, with the faces inside removed) or Keep shapes (put together in one group, unchanged).

## 0.5.5

- Push/Pull: a face pushed level with the face next to it now merges with it (pull a step up to the height beside it and the line between them goes). Hold Ctrl to keep the edges.
- Push/Pull on an open surface: pushing a bump back now shortens its walls instead of leaving overlapping faces. Pushed back flush, the bump disappears into the surface; pushed further, it becomes a dent.

## 0.5.4

- New pages on vormcraft.app: About (vormcraft.app/about), Privacy Policy (vormcraft.app/privacy) and Terms of Use (vormcraft.app/terms). The Help menu links to the Privacy Policy and Terms of Use. You can now reach VormCraft at info@vormcraft.app.

## 0.5.3

- Points: with Select, click where two or more lines meet (a box's corner, say) to select that point; Shift adds or removes points. Then use Move to move it: the faces around it stretch, or fold where they can no longer stay flat. Arrow keys hold the move on the red, green or blue axis, and you can type a distance or dx,dy,dz. Delete erases the lines that meet at a point. Entity Info shows a point's position.
- Google Drive saving, in the Windows app and on vormcraft.app: use the cloud button in the toolbar to connect your Google account, then save, open, and (if you like) autosave a copy to Google Drive. In the Windows app, signing in opens Google's page in your browser, and VormCraft stays signed in between sessions (kept safely in Windows Credential Manager) until you disconnect. Google is still verifying VormCraft: until it has, only accounts on VormCraft's test list can sign in, and others see "Access blocked" from Google. It will work for everyone once Google has verified VormCraft. Don't need it? Hide the button in Settings → Google Drive.

## 0.5.2

- Erasing the line between two flat faces in the same plane (a square and a triangle drawn against it, say) joins them into one face, as in SketchUp, instead of deleting both.
- Erase an edge of a box and draw it again: the faces on both sides come back and the box is closed again.
- Fixed: a face closed by lines could get a second copy of a line it shares with a neighbouring face ("doubled" lines). Lines are shared between faces; only where an edge already has a face on each side (a box's corner) does a new face touch it with a copy of its own, and erasing that line joins the flat faces on either side.
- Fixed: lines on the ground (or any plane) did not close into faces when a shape with an open bottom, such as a box with its bottom deleted, stood on that plane. Drawing or tracing a line now fills every closed shape it completes, on both sides of the line.
- Lines joining the corners of flat shapes now close the face between them even when the shapes face opposite ways (one drawn from below, or reversed): the flat shape is turned round to match, as in SketchUp. Solids are never turned round.
- Rotating, moving or scaling part of a shape (a box's top face, say) no longer stops with "That would bend a face out of flat". The faces connected to it adjust: any that can no longer lie flat fold into flat pieces along new lines, as in SketchUp. Twisting a box's top, lifting one corner or pushing an edge sideways now just works.

## 0.5.1

- Lines drawn between corners of boxes (for example two boxes with flush fronts or tops) now close into a face, like any other closed shape of lines.
- Closing an opening: after deleting a face (the end of a box, say), drawing a line over one of its edges fills it again, as in SketchUp. Tracing the edge of a hole in a face fills the hole.
- Rectangle tool: snap the second corner to a point above or beside the first and the rectangle stands upright (up a wall, across an open end). The arrow keys fix the plane: → faces red, ← faces green, ↑ flat.
- Push/Pull works on shapes whose parts touch only along a line or at a corner (for example two boxes drawn corner to corner). The shared line is split where a pushed face stops, parts pulled into each other merge into one solid, and touching parts are selected together as one object. These used to be refused.

## 0.5.0

- Undo after reopening: the last 100 undo steps are saved with the design, so Ctrl+Z still works after you close and open it again. Each step stores only what changed, so files stay small. Files saved this way need this version of VormCraft or newer.
- New logo, for the app, the web app and the toolbar.
- Ctrl+A selects everything in your model (it used to select the page's text and buttons).
- Copying works as in SketchUp: press Ctrl while using Move or Rotate (before or during the move), a + shows on the cursor, and the copy follows the mouse while the original stays. Copy mode ends with the copy.
- Push/Pull: a pull that would leave two parts touching only along an edge is now refused with a clear message, and your model stays as it was.
- Push/Pull with Ctrl makes a new starting face: an edge stays where the face was, so the new sides are separate faces (handy for stacking floors).
- Web version: browsers on Windows usually run on the built-in graphics, even when the computer has a faster graphics card. VormCraft now notices and shows once how to switch the browser to the faster card (Settings → Graphics card shows the steps too).

## 0.4.6

- Arc and Pie: after the radius, the Measurements box asks how many segments to use (type any number and press Enter, or press Enter to keep 12), then the angle.
- Support VormCraft: if you'd like to chip in for the website and upkeep, the heart on the toolbar (or Help → Support VormCraft) shows how: GitHub Sponsors, or QRIS in Indonesia. VormCraft stays free; nothing else changes.

## 0.4.5

- Fixed: arcs drawn from edge to edge of a face (for example across a corner of a box top) could be drawn on the wrong plane and not connect to the model. They now lie on the face and split it.
- Arc tools: the arrow keys choose the plane the arc is drawn on (↑ flat, → upright facing red, ← upright facing green); press the same arrow again to unlock.

## 0.4.4

- Fixed: in the web version on Android, saved files were named "Model.vorm.txt" instead of "Model.vorm" (and OBJ exports ".obj.txt").
- The window and browser tab title now starts with VormCraft, then the file name: "VormCraft — Kitchen shelf", with • while there are unsaved changes, and the date when looking at an older version.
- The web version now lives at https://vormcraft.app (the old address forwards there).

## 0.4.3

- The mouse pointer shows the icon of the tool you are using (for example a paint bucket for Paint Bucket), with a small triangle at the top left marking the exact point that is clicked.

## 0.4.2

- Circle: after clicking the centre, type the number of sides and press Enter (or just Enter to keep 24), then type the radius and press Enter.
- Tools: the bar above the tool icons hides them into a narrow tab, giving more room to model; click the tab to bring them back (also "Show / Hide Tools" in search). VormCraft remembers your choice.
- Mouse: a double middle-click now re-centres the view (it was a double right-click).

## 0.4.1

- Fixed: importing SketchUp, OBJ and STL files in the Windows app failed with a permission error.

## 0.4.0

- Import SketchUp files (.skp): models come in with their groups and components (as groups), paint and textures, smooth surfaces, and optionally their scenes and guides. SketchUp 2018 and later read well; some older files cannot be read yet.
- Import OBJ and STL files: each object becomes a group, flat areas become single faces you can push and pull, and curved surfaces are smoothed. Choose the file's units (with a size preview) and which way is up.
- Import is on the toolbar and on Ctrl+I.
- Mouse: middle-drag now orbits and right-drag pans. Right-click still opens the menu, and a double right-click still re-centres the view.

## 0.3.0

- VormCraft now also runs as a web app: open https://dobbsbp.github.io/VormCraft/ in Chrome or Edge and choose Install to get it in its own window, with its own icon, on tablets, folding phones, Chromebooks and computers.
- The web app works fully offline once it has been opened, and updates itself like the Windows version (it asks before restarting into a new version).
- Smaller screens: the toolbar wraps onto more rows, and panels float over the view instead of squeezing it.
- The same version number and the same .vorm files on Windows and on the web.

## 0.2.1

- Graphics card: VormCraft now uses the faster graphics card on laptops that have two. Choose High performance, Power saving or Let Windows decide in Settings.
- Help button on the toolbar: keyboard and mouse shortcuts (also F1), what's new, check for updates, report a problem, and About.
- Check for Updates now shows that it is checking, and says clearly what it found.
- Update notes are shown neatly formatted.

## 0.2.0

The first Windows release.

- **Groups:** Ctrl+G makes a group that never sticks to anything else; double-click to edit inside it; Explode, Hide/Unhide.
- **Scenes:** save views (camera, hidden groups, style), switch with tabs or Page Up/Down, and play them as a slideshow.
- **Display styles:** Textured, Shaded, Wireframe and X-ray; perspective or parallel projection; background colour.
- **Right-click menu:** Entity Info, Erase, Hide, group commands, Select, Reverse Faces, Flip Along, Soften/Unsoften Edges, Zoom Selection.
- **Autosave:** every minute when something changed, to a backup folder; unsaved work is offered back if VormCraft closes without saving.
- **History:** each design keeps its earlier versions; look at any of them and restore it without losing what came after.
- **Settings:** autosave frequency and backup folder, history size, update checks.
- **Updates:** VormCraft checks for a new version when it starts and installs it with one click.
- **.vorm files** open with a double-click. Files from every earlier version still open; the first save over an older file keeps a backup of it.

## 0.1.0

Drawing, Push/Pull, Offset, Follow Me, Move/Rotate/Scale, materials and textures, guides, text, STL and OBJ export. Run from source only.
