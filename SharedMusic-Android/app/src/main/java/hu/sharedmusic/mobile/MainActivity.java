package hu.sharedmusic.mobile;

import android.app.*;
import android.content.*;
import android.media.*;
import android.net.Uri;
import android.os.*;
import android.security.keystore.*;
import android.util.Base64;
import android.view.*;
import android.webkit.*;
import androidx.documentfile.provider.DocumentFile;
import androidx.webkit.*;
import org.json.*;
import java.io.*;
import java.net.*;
import java.security.KeyStore;
import java.util.*;
import java.util.concurrent.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;

public class MainActivity extends Activity {
    private WebView web;
    private SharedPreferences prefs;
    private final ExecutorService io = Executors.newFixedThreadPool(3);
    private MediaPlayer player;
    private boolean ready;
    private int generation;
    private AudioManager sound;
    private AudioFocusRequest focus;
    private ValueCallback<Uri[]> chooser;
    private int folderRequest;
    private static final String ORIGIN="https://appassets.androidplatform.net";

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        prefs=getSharedPreferences("library",MODE_PRIVATE);
        sound=getSystemService(AudioManager.class);
        focus=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setOnAudioFocusChangeListener(change->{ if(change<0) event("interrupt",0); }).build();
        web=new WebView(this);
        web.setBackgroundColor(0xff10111a);
        setContentView(web);
        web.setOnApplyWindowInsetsListener((v,i)->{
            v.setPadding(i.getSystemWindowInsetLeft(),i.getSystemWindowInsetTop(),
                i.getSystemWindowInsetRight(),i.getSystemWindowInsetBottom());
            return i.consumeSystemWindowInsets();
        });
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        WebViewAssetLoader assets=new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/",new WebViewAssetLoader.AssetsPathHandler(this)).build();
        web.setWebViewClient(new WebViewClient(){
            public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
                return assets.shouldInterceptRequest(r.getUrl());
            }
            public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){
                if(!r.isForMainFrame()) return false;
                Uri u=r.getUrl();
                if(r.hasGesture() && "https".equals(u.getScheme()))
                    try{startActivity(new Intent(Intent.ACTION_VIEW,u));}catch(ActivityNotFoundException ignored){}
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> cb,FileChooserParams p){
                if(chooser!=null) chooser.onReceiveValue(null);
                chooser=cb;
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).setType(Arrays.asList(p.getAcceptTypes()).contains("image/*")?"image/*":"*/*")
                    .addCategory(Intent.CATEGORY_OPENABLE),2);
                return true;
            }
        });
        if(!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)){
            new AlertDialog.Builder(this).setMessage("Frissítsd az Android System WebView alkalmazást.")
                .setPositiveButton("Bezárás",(d,w)->finish()).show();
            return;
        }
        WebViewCompat.addWebMessageListener(web,"Mobile",Collections.singleton(ORIGIN),
            (v,m,o,main,reply)->{if(main) dispatch(m.getData());});
        web.loadUrl(ORIGIN+"/assets/index.html");
    }
    private void event(String name,Object value){
        runOnUiThread(()->{
            if(!isDestroyed()) web.evaluateJavascript("window.receive && receive("+
                JSONObject.quote(name)+","+JSONObject.quote(String.valueOf(value))+")",null);
        });
    }
    private void dispatch(String msg){
        try{
            JSONObject q=new JSONObject(msg);
            String cmd=q.getString("cmd");
            int id=q.getInt("id");
            try{
                switch(cmd){
                    case "exit": moveTaskToBack(true);break;
                    case "folder":
                        folderRequest=id;
                        startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE),1);return;
                    case "load": prepare(q);break;
                    case "release": release();break;
                    case "play":
                        if(ready && sound.requestAudioFocus(focus)==AudioManager.AUDIOFOCUS_REQUEST_GRANTED) player.start();
                        else throw new IOException("A lejátszás nem indítható.");
                        break;
                    case "pause": if(ready) player.pause();break;
                    case "seek": if(ready) player.seekTo(q.getInt("ms"),MediaPlayer.SEEK_CLOSEST);break;
                    case "volume": if(player!=null){float f=(float)q.getDouble("v");player.setVolume(f,f);}break;
                    case "position": event("ok"+id,ready?player.getCurrentPosition():0);return;
                    default:
                        io.execute(()->{
                            try{event("ok"+id,background(cmd,q));}
                            catch(Exception e){event("err"+id,e.getMessage());}
                        });return;
                }
                event("ok"+id,"");
            }catch(Exception e){event("err"+id,e.getMessage());}
        }catch(JSONException ignored){}
    }
    private void release(){
        if(player!=null) player.release();
        ready=false;player=null;sound.abandonAudioFocusRequest(focus);
    }
    private void prepare(JSONObject q)throws Exception{
        release();
        int g=generation=q.getInt("g");
        player=new MediaPlayer();
        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build());
        player.setOnPreparedListener(p->{if(player==p){ready=true;event("ready"+g,p.getDuration());}});
        player.setOnCompletionListener(p->{if(player==p) event("end"+g,0);});
        player.setOnErrorListener((p,a,b)->{if(player==p){ready=false;event("error"+g,b);}return true;});
        String uri=prefs.getString("file."+q.getString("key"),null);
        if(uri!=null) player.setDataSource(this,Uri.parse(uri));
        else player.setDataSource(https(q.getString("url")).toString());
        player.prepareAsync();
    }
    private URL https(String s)throws Exception{
        URL u=new URL(s);
        if(!"https".equals(u.getProtocol())) throw new IOException("HTTPS-hivatkozás szükséges.");
        return u;
    }
    private DocumentFile document(Uri u){return "file".equals(u.getScheme())?DocumentFile.fromFile(new File(u.getPath())):DocumentFile.fromSingleUri(this,u);}
    private Object background(String cmd,JSONObject q)throws Exception{
        String key="file."+q.optString("key");
        switch(cmd){
            case "save": case "restore": return session(q.optString("token",null));
            case "directory": return prefs.getString("folder","Alkalmazás saját mappája");
            case "files":
                JSONArray list=new JSONArray();
                for(Map.Entry<String,?> entry:prefs.getAll().entrySet()){
                    if(!entry.getKey().startsWith("file."))continue;
                    try{
                        Uri uri=Uri.parse(entry.getValue().toString());
                        DocumentFile doc=document(uri);
                        if(doc!=null && doc.exists()) list.put(entry.getKey().substring(5));
                    }catch(Exception ignored){}
                }
                return list;
            case "remove":
                String saved=prefs.getString(key,null);
                if(saved!=null && !document(Uri.parse(saved)).delete())
                    throw new IOException("A fájl nem törölhető.");
                prefs.edit().remove(key).commit();return "";
            case "download": return download(key,q);
            case "duration":
                MediaMetadataRetriever r=new MediaMetadataRetriever();
                try{
                    r.setDataSource(https(q.getString("url")).toString(),new HashMap<>());
                    return r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
                }finally{r.release();}
            default: throw new IOException("Ismeretlen művelet.");
        }
    }
    private String download(String key,JSONObject q)throws Exception{
        if(prefs.contains(key))throw new IOException("Már letöltve. Előbb töröld a korábbi mentést.");
        HttpURLConnection c=(HttpURLConnection)https(q.getString("url")).openConnection();
        c.setConnectTimeout(15000);c.setReadTimeout(30000);
        DocumentFile file=null;
        try{
            String type=c.getContentType();
            if(c.getResponseCode()!=200 || type==null || !(type.startsWith("audio/") ||
                type.startsWith("video/") || type.startsWith("application/octet-stream")))
                throw new IOException("Nem közvetlen médiafájl.");
            type=type.split(";")[0];
            String dir=prefs.getString("folder",null);
            DocumentFile root=dir==null?DocumentFile.fromFile(getFilesDir()):
                DocumentFile.fromTreeUri(this,Uri.parse(dir));
            String name=q.getString("title").replaceAll("[^\\p{L}\\p{N} _-]","_")+"-"+UUID.randomUUID().toString().substring(0,8);
            file=root.createFile(type,name);
            if(file==null)throw new IOException("Válassz írható mappát.");
            try(InputStream in=c.getInputStream();OutputStream out=getContentResolver().openOutputStream(file.getUri())){
                byte[] buf=new byte[65536];int n;long size=0;
                while((n=in.read(buf))!=-1){out.write(buf,0,n);size+=n;}
                if(size==0 || (c.getContentLengthLong()>0 && size!=c.getContentLengthLong()))
                    throw new IOException("Hiányos letöltés.");
            }
            prefs.edit().putString(key,file.getUri().toString()).commit();
            return "";
        }catch(Exception e){if(file!=null)file.delete();throw e;}
        finally{c.disconnect();}
    }
    private synchronized String session(String token)throws Exception{
        String data=prefs.getString("session",null);
        if(token==null && data==null)return "";
        if("".equals(token)){prefs.edit().remove("session").commit();return "";}
        KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);
        if(!ks.containsAlias("sm")){
            KeyGenerator gen=KeyGenerator.getInstance("AES","AndroidKeyStore");
            gen.init(new KeyGenParameterSpec.Builder("sm",KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build());
            gen.generateKey();
        }
        java.security.Key key=ks.getKey("sm",null);
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        if(token==null){
            String[] parts=data.split(":");
            cipher.init(Cipher.DECRYPT_MODE,key,new GCMParameterSpec(128,Base64.decode(parts[0],2)));
            return new String(cipher.doFinal(Base64.decode(parts[1],2)),"UTF-8");
        }
        cipher.init(Cipher.ENCRYPT_MODE,key);
        prefs.edit().putString("session",Base64.encodeToString(cipher.getIV(),2)+":"+
            Base64.encodeToString(cipher.doFinal(token.getBytes("UTF-8")),2)).commit();
        return "";
    }
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        Uri u=result==RESULT_OK && data!=null?data.getData():null;
        if(request==2 && chooser!=null){chooser.onReceiveValue(u==null?null:new Uri[]{u});chooser=null;}
        if(request==1){
            if(u==null){event("err"+folderRequest,"Megszakítva");return;}
            try{
                getContentResolver().takePersistableUriPermission(u,data.getFlags()&3);
                prefs.edit().putString("folder",u.toString()).apply();
                event("ok"+folderRequest,u);
            }catch(Exception e){event("err"+folderRequest,e.getMessage());}
        }
    }
    @Override public void onBackPressed(){web.evaluateJavascript("window.back && back()",null);}
    @Override protected void onDestroy(){release();io.shutdownNow();web.destroy();super.onDestroy();}
}

